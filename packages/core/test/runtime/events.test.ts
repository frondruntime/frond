import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { readyResult } from "../readyResult";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

type Runtime = Frond.Runtime;
type RuntimeEvent = Frond.RuntimeEvent;

/** Starts reading `runtime.events` now; the fiber answers every event once the stream ends. */
const record = (runtime: Runtime): Fiber.Fiber<ReadonlyArray<RuntimeEvent>> =>
  Effect.runSync(Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true }));

const tagsOf = (events: ReadonlyArray<RuntimeEvent>): ReadonlyArray<string> =>
  events.map((event) => event._tag);

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/** The starts and the ends they pair with, by the ids each tag carries. */
const pairKey = (event: RuntimeEvent): string | undefined => {
  switch (event._tag) {
    case "AcquireStarted":
    case "AcquireEnded":
      return `acquire ${event.node} ${event.keyText} ${event.job}`;
    case "CallStarted":
    case "CallEnded":
      return `call ${event.node} ${event.keyText} ${event.job}`;
    case "CloseStarted":
    case "CloseEnded":
      return `close ${event.node} ${event.keyText} ${event.job}`;
    case "LiveStarted":
    case "LiveEnded":
      return `live ${event.node} ${event.keyText} ${event.incarnation} ${event.run}`;
    case "WorkflowStarted":
    case "WorkflowEnded":
      return `workflow ${event.run}`;
    case "IncarnationEnded":
    case "ValidityChanged":
      return undefined;
  }
};

/** Every start with no end, or an end before its start, or an end with no start. */
const unpaired = (events: ReadonlyArray<RuntimeEvent>): ReadonlyArray<string> => {
  const open = new Map<string, number>();
  const wrong: Array<string> = [];
  for (const event of events) {
    const key = pairKey(event);
    if (key === undefined) {
      continue;
    }
    if (event._tag.endsWith("Started")) {
      if (open.has(key)) {
        wrong.push(`${key} started twice`);
      }
      open.set(key, event.seq);
    } else if (open.delete(key) === false) {
      wrong.push(`${key} ended without a start`);
    }
  }
  return [...wrong, ...Array.from(open.keys(), (key) => `${key} never ended`)];
};

class Ledger extends Frond.Node(
  {
    name: "Ledger",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("ledger");
      },
      { timeout: "unbounded" }
    ),
    live: Frond.Live(function* () {
      yield* Effect.never;
    }),
    operations: {
      save: Frond.Operation(
        function* (_ctx, value: number) {
          return yield* Effect.succeed(value);
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

describe("the runtime's events", () => {
  test("pairs every start with its end: acquire, live, call, incarnation and close", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    expect(await run(ledger.operations.save(1))).toBe(1);
    await run(ledger.evict);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(tagsOf(events)).toEqual([
      "AcquireStarted",
      "AcquireEnded",
      "LiveStarted",
      "CallStarted",
      "CallEnded",
      "IncarnationEnded",
      "CloseStarted",
      "LiveEnded",
      "CloseEnded",
    ]);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const event of events) {
      expect(event).toMatchObject({ node: "Ledger", keyText: "", incarnation: 1 });
    }
    expect(events).toMatchObject([
      { _tag: "AcquireStarted" },
      { _tag: "AcquireEnded", end: "Success" },
      { _tag: "LiveStarted", run: 1 },
      { _tag: "CallStarted", call: "save" },
      { _tag: "CallEnded", call: "save", end: "Success" },
      { _tag: "IncarnationEnded", reason: "Evicted" },
      { _tag: "CloseStarted" },
      { _tag: "LiveEnded", run: 1, end: "Interrupted" },
      { _tag: "CloseEnded", end: "Success" },
    ]);
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("ends every start the runtime's stop causes before its stream completes", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(tagsOf(events)).toEqual([
      "AcquireStarted",
      "AcquireEnded",
      "LiveStarted",
      "IncarnationEnded",
      "CloseStarted",
      "LiveEnded",
      "CloseEnded",
    ]);
    expect(events[3]).toMatchObject({ reason: "Stopped" });
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("carries ids, names and the key text, never params, input, failure or defect", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    class Vault extends Frond.Node(
      {
        name: "Vault",
        key: Frond.Key.structure<{ readonly token: string }>(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ filter: "secret-params" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`vault ${ctx.key.token}`);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
        operations: {
          open: Frond.Operation(
            function* (_ctx, input: string) {
              return yield* Effect.fail(`secret-failure ${input}`);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
          crash: Frond.Operation(
            function* (_ctx, input: string) {
              return yield* Effect.die(new Error(`secret-defect ${input}`));
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const vault = runtime.handle(Vault, { token: "vault-a" });
    await run(vault.read);
    await run(Effect.exit(vault.operations.open("secret-input")));
    await run(Effect.exit(vault.operations.crash("secret-input")));
    await run(vault.refresh({ filter: "secret-refresh" }));
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events).toContainEqual(expect.objectContaining({ _tag: "CallStarted", call: "open" }));
    expect(events).toContainEqual(expect.objectContaining({ _tag: "CallStarted", call: "crash" }));
    expect(events).toContainEqual(
      expect.objectContaining({ _tag: "CallStarted", call: "refresh" })
    );
    // The typed failure ends as `Failure`, the defect as `Defect`.
    expect(
      events.flatMap((event) => (event._tag === "CallEnded" ? [`${event.call} ${event.end}`] : []))
    ).toEqual(["open Failure", "crash Defect", "refresh Success"]);
    expect(JSON.stringify(events)).not.toContain("secret");
    // Devtools data is test data, so an event names its instance by its key text.
    expect(
      new Set(events.map((event) => ("keyText" in event ? event.keyText : undefined)))
    ).toEqual(new Set(['{"token":"vault-a"}']));
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("ends an acquire and a call whose settles the kernel refuses", async () => {
    const { realm, runtime, failures } = host();
    const recording = record(runtime);
    const entered = open();
    const gate = open();
    const callEntered = open();
    const callGate = open();
    let first = true;
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            if (first) {
              first = false;
              // The evict cannot interrupt this wait: the acquire settles after its incarnation ended.
              yield* Effect.uninterruptible(
                Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(gate))
              );
            }
            return "slow";
          },
          { timeout: "unbounded" }
        ),
        operations: {
          hold: Frond.Operation(
            function* () {
              yield* Effect.uninterruptible(
                Effect.andThen(Deferred.succeed(callEntered, undefined), Deferred.await(callGate))
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const slow = runtime.handle(Slow);
    const reader = Effect.runFork(Effect.exit(slow.read));
    await run(Deferred.await(entered));
    await run(slow.evict);
    release(gate);
    await run(Fiber.await(reader));
    await run(turns);
    const caller = Effect.runFork(Effect.exit(slow.operations.hold()));
    await run(Deferred.await(callEntered));
    await run(slow.evict);
    release(callGate);
    await run(Fiber.await(caller));
    await run(turns);
    expect(readyResult(peek(realm, slow.state))).toMatchObject({ _tag: "Idle" });
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(tagsOf(events)).toEqual([
      "AcquireStarted",
      "IncarnationEnded",
      "CloseStarted",
      "AcquireEnded",
      "CloseEnded",
      "AcquireStarted",
      "AcquireEnded",
      "CallStarted",
      "IncarnationEnded",
      "CloseStarted",
      "CallEnded",
      "CloseEnded",
    ]);
    // Each body's fiber was interrupted while it waited, so it ends interrupted once the wait is
    // over, and its settle is refused all the same.
    // The call ran on the key's next incarnation, named by the job that acquired it.
    expect(events[3]).toMatchObject({ end: "Interrupted", incarnation: 1 });
    expect(events[10]).toMatchObject({ end: "Interrupted", incarnation: 3 });
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("hands a reader that attaches after a live run started that run's end", async () => {
    const { runtime, failures } = host();
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    const recording = record(runtime);
    await run(ledger.evict);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events).toContainEqual(
      expect.objectContaining({ _tag: "LiveEnded", run: 1, end: "Interrupted" })
    );
    expect(failures).toEqual([]);
  });

  test("pairs a live body's runs by their ordinal when a refresh restarts it", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("feed");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
        live: Frond.Live(function* () {
          yield* Effect.never;
        }),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    await run(turns);
    await run(feed.refresh({ page: 2 }));
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    const live = events.filter(
      (event) => event._tag === "LiveStarted" || event._tag === "LiveEnded"
    );
    // The run that replaces another starts before the one it replaces has stopped.
    expect(live).toMatchObject([
      { _tag: "LiveStarted", run: 1 },
      { _tag: "LiveStarted", run: 2 },
      { _tag: "LiveEnded", run: 1, end: "Interrupted" },
      { _tag: "LiveEnded", run: 2, end: "Interrupted" },
    ]);
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("ends a live body that dies with Defect, though its run recovers", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    const defect = new Error("live died");
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("broken");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(defect);
        }),
      }
    ) {}
    await run(runtime.handle(Broken).read);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.filter((event) => event._tag === "LiveEnded")).toMatchObject([
      { run: 1, end: "Defect" },
    ]);
    expect(JSON.stringify(events)).not.toContain("live died");
    expect(failures).toEqual([defect]);
  });

  test("ends a live body whose cleanup dies under the close with Defect, as an acquire's does", async () => {
    const { runtime } = host();
    const recording = record(runtime);
    const defect = new Error("cleanup died");
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("feed");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.ensuring(Effect.never, Effect.die(defect));
        }),
      }
    ) {}
    await run(runtime.handle(Feed).read);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.filter((event) => event._tag === "LiveEnded")).toMatchObject([
      { run: 1, end: "Defect" },
    ]);
  });

  test("ends an acquire that fails with Failure and one that dies with Defect", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    class Refused extends Frond.Node(
      {
        name: "Refused",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("refused");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Crashed extends Frond.Node(
      {
        name: "Crashed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(new Error("crashed"));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(Effect.exit(runtime.handle(Refused).read));
    await run(Effect.exit(runtime.handle(Crashed).read));
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.filter((event) => event._tag === "AcquireEnded")).toMatchObject([
      { node: "Refused", end: "Failure" },
      { node: "Crashed", end: "Defect" },
    ]);
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("ends a refresh whose staged write dies as it lands with Defect", async () => {
    const { realm, runtime, failures } = host();
    const recording = record(runtime);
    const gate = open();
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<Box<boolean>>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, false));
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            ctx.update((read) => {
              if (read(ctx.result)) {
                throw new Error("locked");
              }
            });
            yield* Deferred.await(gate);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const cart = runtime.handle(Cart);
    const locked = (await run(cart.read)).result;
    const moving = Effect.runFork(cart.refresh());
    await run(turns);
    Realm.update(realm, (_read, write) => {
      write(locked, true);
    });
    release(gate);
    await run(Effect.exit(Fiber.join(moving)));
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.filter((event) => event._tag === "CallEnded")).toMatchObject([
      { node: "Cart", call: "refresh", end: "Defect" },
    ]);
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("ends a close whose finalizer dies with Defect and a clean close with Success", async () => {
    const { runtime, failures } = host();
    const recording = record(runtime);
    const defect = new Error("finalizer died");
    let dies = true;
    class Leaky extends Frond.Node(
      {
        name: "Leaky",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            const dying = dies;
            yield* Effect.addFinalizer(() => (dying ? Effect.die(defect) : Effect.void));
            return "leaky";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const leaky = runtime.handle(Leaky);
    await run(leaky.read);
    dies = false;
    await run(leaky.evict);
    await run(turns);
    await run(leaky.read);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.filter((event) => event._tag === "CloseEnded")).toMatchObject([
      { incarnation: 1, end: "Defect" },
      { incarnation: 3, end: "Success" },
    ]);
    expect(JSON.stringify(events)).not.toContain("finalizer died");
    expect(unpaired(events)).toEqual([]);
    expect(failures).toEqual([defect]);
  });

  test("delivers a job's events though a Sorus watcher throws in that job", async () => {
    const realm = Realm.make({
      onError: (error) => {
        throw error;
      },
    });
    const { runtime, failures } = host(realm);
    const recording = record(runtime);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    const broken = new Error("watcher");
    const unwatch = Realm.watch(
      realm,
      (read) => read(ledger.state)._tag,
      (tag) => {
        if (tag !== "Ready") {
          throw broken;
        }
      }
    );
    await run(ledger.evict);
    await run(turns);
    unwatch();
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(tagsOf(events)).toEqual([
      "AcquireStarted",
      "AcquireEnded",
      "LiveStarted",
      "IncarnationEnded",
      "CloseStarted",
      "LiveEnded",
      "CloseEnded",
    ]);
    expect(failures).toContain(broken);
  });

  test("runs a consumer off the job's stack, once the job's Sorus write is done", async () => {
    const { realm, runtime, failures, scheduler } = host();
    const ledger = runtime.handle(Ledger);
    const seen: Array<{ running: string | undefined; state: unknown }> = [];
    const consumer = Effect.runSync(
      Effect.forkDetach(
        Stream.runForEach(runtime.events, (event) =>
          Effect.sync(() => {
            if (event._tag === "IncarnationEnded") {
              seen.push({
                running: scheduler.running(),
                state: readyResult(peek(realm, ledger.state))._tag,
              });
            }
          })
        ),
        { startImmediately: true }
      )
    );
    await run(ledger.read);
    await run(turns);
    await run(ledger.evict);
    await run(turns);
    // The evict's job emitted IncarnationEnded before its write; the consumer read the write.
    expect(seen).toEqual([{ running: undefined, state: "Idle" }]);
    await run(runtime.stop);
    expect(await run(Fiber.await(consumer))).toEqual(Exit.void);
    expect(failures).toEqual([]);
  });

  test("shows events a full subscription dropped as a gap in seq", async () => {
    const gate = open();
    const received: Array<number> = [];
    const sink: Frond.Sink = {
      name: "slow",
      capacity: 2,
      receive: (event) =>
        Effect.andThen(
          Deferred.await(gate),
          Effect.sync(() => {
            received.push(event.seq);
          })
        ),
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    const recording = record(runtime);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    await run(ledger.operations.save(1));
    await run(ledger.operations.save(2));
    await run(turns);
    release(gate);
    await run(turns);
    await run(runtime.stop);
    await run(turns);
    const all = (await run(Fiber.join(recording))).map((event) => event.seq);
    expect(all).toEqual(all.map((_seq, index) => index + 1));
    // The sink held its first event, then two more; the rest slid out until it read again.
    expect(received.every((seq, index) => index === 0 || seq > (received[index - 1] ?? 0))).toBe(
      true
    );
    expect(received.some((seq, index) => index > 0 && seq > (received[index - 1] ?? 0) + 1)).toBe(
      true
    );
    expect(received.length).toBeLessThan(all.length);
    expect(failures).toEqual([]);
  });

  test("keeps a sink reading after its receive fails, dies or throws", async () => {
    const received: Array<string> = [];
    let count = 0;
    const sink: Frond.Sink = {
      name: "flaky",
      receive: (event) => {
        count += 1;
        if (count === 1) {
          throw new Error("thrown");
        }
        if (count === 2) {
          return Effect.fail("failed");
        }
        if (count === 3) {
          return Effect.die(new Error("died"));
        }
        return Effect.sync(() => {
          received.push(event._tag);
        });
      },
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    await run(ledger.operations.save(1));
    await run(turns);
    expect(received).toEqual(["CallStarted", "CallEnded"]);
    await run(runtime.stop);
    await run(turns);
    expect(received).toEqual([
      "CallStarted",
      "CallEnded",
      "IncarnationEnded",
      "CloseStarted",
      "LiveEnded",
      "CloseEnded",
    ]);
    expect(failures).toEqual([]);
  });

  test("hands a sink the first job's first event, stop waits on no sink and ends it", async () => {
    const stuck = open();
    const received: Array<number> = [];
    const sink: Frond.Sink = {
      name: "stuck",
      receive: (event) =>
        Effect.andThen(
          Effect.sync(() => {
            received.push(event.seq);
          }),
          Deferred.await(stuck)
        ),
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    await run(runtime.handle(Ledger).read);
    await run(turns);
    await run(runtime.stop);
    expect(received).toEqual([1]);
    // Stop interrupted the sink in its `receive`, so the events it had not read are lost.
    release(stuck);
    await run(turns);
    expect(received).toEqual([1]);
    expect(failures).toEqual([]);
  });

  test("hands a sink that keeps up every event, stop's own ends among them", async () => {
    const received: Array<RuntimeEvent> = [];
    const sink: Frond.Sink = {
      name: "keeping up",
      receive: (event) =>
        Effect.sync(() => {
          received.push(event);
        }),
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    const recording = record(runtime);
    await run(runtime.handle(Ledger).read);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    await run(turns);
    expect(tagsOf(events).at(-1)).toBe("CloseEnded");
    expect(received).toEqual([...events]);
    expect(failures).toEqual([]);
  });

  test("stop releases a sink blocked in an interruptible receive", async () => {
    const entered = Deferred.makeUnsafe<Fiber.Fiber<unknown, unknown>>();
    let released = false;
    const sink: Frond.Sink = {
      name: "blocked",
      receive: () =>
        Effect.withFiber((fiber) =>
          Effect.ensuring(
            Effect.andThen(Deferred.succeed(entered, fiber), Effect.never),
            Effect.sync(() => {
              released = true;
            })
          )
        ),
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    await run(runtime.handle(Ledger).read);
    const consumer = await run(Deferred.await(entered));
    try {
      await run(runtime.stop);
      await run(turns);
      expect(released).toBe(true);
      expect(consumer.pollUnsafe()).toBeDefined();
      expect(failures).toEqual([]);
    } finally {
      await run(Fiber.interrupt(consumer));
      await run(runtime.stop);
    }
  });

  test("ends a stream run once stop began at once, and emits nothing after stop", async () => {
    const { runtime, failures } = host();
    await run(runtime.handle(Ledger).read);
    await run(runtime.stop);
    expect(await run(Stream.runCollect(runtime.events))).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("dies starting a runtime whose sink's capacity is not a whole number of at least 1", () => {
    const sink: Frond.Sink = { name: "empty", capacity: 0, receive: () => Effect.void };
    const started = Effect.runSyncExit(
      Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make(), sinks: [sink] })
    );
    expect(Exit.isFailure(started) && Cause.squash(started.cause) instanceof RangeError).toBe(true);
  });

  test("stamps each event with the runtime's clock, which a test clock moves", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const runtime = yield* Testing.start();
          const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
            startImmediately: true,
          });
          yield* TestClock.adjust("5 seconds");
          yield* runtime.handle(Ledger).read;
          yield* TestClock.adjust("2 seconds");
          yield* runtime.stop;
          const events = yield* Fiber.join(recording);
          expect(events[0]?.at).toBe(5000);
          expect(events.at(-1)?.at).toBe(7000);
        }),
        TestClock.layer()
      )
    ));
  test("ends an evicted call once, though its body's close overran the close time limit", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const gate = yield* Deferred.make<void>();
          const started = yield* Deferred.make<void>();
          class Upload extends Frond.Node(
            { name: "Upload", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
            {
              acquire: Frond.Acquire(
                function* () {
                  return yield* Effect.succeed(1);
                },
                { timeout: "5 seconds" }
              ),
              operations: {
                // A body whose release waits on `gate`, past the runtime's close time limit.
                send: Frond.Operation(
                  function* () {
                    yield* Effect.addFinalizer(() => Deferred.await(gate));
                    yield* Deferred.succeed(started, undefined);
                    yield* Effect.never;
                  },
                  { admission: "queue", timeout: "unbounded" }
                ),
              },
            }
          ) {}
          const runtime = yield* Testing.start({ closeTimeout: "1 second" });
          const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
            startImmediately: true,
          });
          const upload = runtime.handle(Upload);
          const sending = yield* Effect.forkChild(Effect.flip(upload.operations.send()));
          yield* Deferred.await(started);
          yield* upload.evict;
          yield* turns;
          yield* TestClock.adjust("1 second");
          expect(yield* Fiber.join(sending)).toEqual({ _tag: "Interrupted", reason: "Evicted" });
          yield* turns;
          yield* Effect.exit(runtime.stop);
          const events = yield* Fiber.join(recording);
          yield* Deferred.succeed(gate, undefined);
          yield* turns;
          // The body had not ended when its close gave up on it, so its end is the interrupt's.
          expect(
            events.flatMap((event) => (event._tag === "CallEnded" ? [event.end] : []))
          ).toEqual(["Interrupted"]);
          expect(unpaired(events)).toEqual([]);
        }),
        TestClock.layer()
      )
    ));

  test("ends an acquire stop interrupted once, though its cleanup overran the close time limit", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const gate = yield* Deferred.make<void>();
          const started = yield* Deferred.make<void>();
          class Feed extends Frond.Node(
            { name: "Feed", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
            {
              // An acquire whose cleanup waits on `gate`, past the runtime's close time limit.
              acquire: Frond.Acquire(
                function* () {
                  yield* Deferred.succeed(started, undefined);
                  return yield* Effect.ensuring(Effect.never, Deferred.await(gate));
                },
                { timeout: "unbounded" }
              ),
            }
          ) {}
          const runtime = yield* Testing.start({ closeTimeout: "1 second" });
          const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
            startImmediately: true,
          });
          const reading = yield* Effect.forkChild(Effect.flip(runtime.handle(Feed).read));
          yield* Deferred.await(started);
          const stopping = yield* Effect.forkChild(Effect.exit(runtime.stop), {
            startImmediately: true,
          });
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(stopping);
          expect(yield* Fiber.join(reading)).toEqual({ _tag: "Interrupted", reason: "Stopped" });
          const events = yield* Fiber.join(recording);
          yield* Deferred.succeed(gate, undefined);
          yield* turns;
          // The acquire had not ended when its close gave up on it, so its end is the interrupt's.
          expect(
            events.flatMap((event) => (event._tag === "AcquireEnded" ? [event.end] : []))
          ).toEqual(["Interrupted"]);
          expect(unpaired(events)).toEqual([]);
        }),
        TestClock.layer()
      )
    ));

  test("ends a live body stop interrupted once, though its cleanup overran the close time limit", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const gate = yield* Deferred.make<void>();
          const started = yield* Deferred.make<void>();
          class Feed extends Frond.Node(
            { name: "Feed", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
            {
              acquire: Frond.Acquire(
                function* () {
                  return yield* Effect.succeed(1);
                },
                { timeout: "unbounded" }
              ),
              // A live body whose cleanup waits on `gate`, past the runtime's close time limit.
              live: Frond.Live(function* () {
                yield* Deferred.succeed(started, undefined);
                yield* Effect.ensuring(Effect.never, Deferred.await(gate));
              }),
            }
          ) {}
          const runtime = yield* Testing.start({ closeTimeout: "1 second" });
          const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
            startImmediately: true,
          });
          yield* runtime.handle(Feed).read;
          yield* Deferred.await(started);
          const stopping = yield* Effect.forkChild(Effect.exit(runtime.stop), {
            startImmediately: true,
          });
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(stopping);
          const events = yield* Fiber.join(recording);
          yield* Deferred.succeed(gate, undefined);
          yield* turns;
          expect(events.map((event) => event._tag)).toEqual([
            "AcquireStarted",
            "AcquireEnded",
            "LiveStarted",
            "IncarnationEnded",
            "CloseStarted",
            "LiveEnded",
            "CloseEnded",
          ]);
          // The body had not ended when its close gave up on it, so its end is the interrupt's.
          expect(
            events.flatMap((event) => (event._tag === "LiveEnded" ? [event.end] : []))
          ).toEqual(["Interrupted"]);
        }),
        TestClock.layer()
      )
    ));

  // The first incarnation's call hangs in its cleanup past the close limit, so that close gives up
  // and the second incarnation is acquired and starts its own live body. The stop that follows
  // completes a stream in which both incarnations' live bodies started and ended.
  const cleanups = [
    { finishes: "finishes 1.5 seconds after the evict", cleanup: Effect.sleep("1500 millis") },
    { finishes: "never finishes", cleanup: Effect.never },
  ] as const;
  for (const { finishes, cleanup } of cleanups) {
    test(`ends every live body before the stream completes, after a close gave up on a call whose cleanup ${finishes}`, () =>
      run(
        Effect.provide(
          Effect.gen(function* () {
            const started = yield* Deferred.make<void>();
            let incarnations = 0;
            class Upload extends Frond.Node(
              { name: "Upload", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
              {
                acquire: Frond.Acquire(
                  function* () {
                    incarnations += 1;
                    return yield* Effect.succeed(incarnations);
                  },
                  { timeout: "5 seconds" }
                ),
                live: Frond.Live(function* () {
                  yield* Effect.never;
                }),
                operations: {
                  send: Frond.Operation(
                    function* () {
                      yield* Effect.addFinalizer(() => cleanup);
                      yield* Deferred.succeed(started, undefined);
                      yield* Effect.never;
                    },
                    { admission: "queue", timeout: "unbounded" }
                  ),
                },
              }
            ) {}
            const runtime = yield* Testing.start({ closeTimeout: "1 second" });
            const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
              startImmediately: true,
            });
            const upload = runtime.handle(Upload);
            const sending = yield* Effect.forkChild(Effect.flip(upload.operations.send()));
            yield* Deferred.await(started);
            yield* upload.evict;
            const next = yield* Effect.forkChild(upload.read, { startImmediately: true });
            yield* turns;
            yield* TestClock.adjust("1 second");
            // The close gave up at its limit: the caller is answered and the next incarnation is up.
            expect(yield* Fiber.join(sending)).toEqual({ _tag: "Interrupted", reason: "Evicted" });
            expect((yield* Fiber.join(next)).result).toBe(2);
            yield* turns;
            const stopping = yield* Effect.forkChild(Effect.exit(runtime.stop), {
              startImmediately: true,
            });
            yield* turns;
            yield* TestClock.adjust("1 second");
            yield* turns;
            yield* Fiber.join(stopping);
            const events = yield* Fiber.join(recording);
            expect(unpaired(events)).toEqual([]);
            const startedOn = events.flatMap((event) =>
              event._tag === "LiveStarted" ? [event.incarnation] : []
            );
            expect(new Set(startedOn).size).toBe(2);
            expect(
              events.flatMap((event) => (event._tag === "LiveEnded" ? [event.incarnation] : []))
            ).toEqual(startedOn);
          }),
          TestClock.layer()
        )
      ));
  }
});

// Type contracts: each refusal sits beside the code that compiles.
export const contracts = (runtime: Frond.Runtime) => {
  const events: Stream.Stream<Frond.RuntimeEvent> = runtime.events;
  const names = Stream.map(events, (event) => {
    if (event._tag === "WorkflowStarted" || event._tag === "WorkflowEnded") {
      const stamped: readonly [number, number, string, number] = [
        event.seq,
        event.at,
        event.workflow,
        event.run,
      ];
      // @ts-expect-error a workflow's run belongs to the runtime, not to a node
      const node: string = event.node;
      if (event._tag === "WorkflowEnded") {
        const recover: Frond.RecoverEnd = event.recover;
        return [stamped, node, event.end, recover] as const;
      }
      return [stamped, node] as const;
    }
    const ids: readonly [number, number, string, string, number] = [
      event.seq,
      event.at,
      event.node,
      event.keyText,
      event.incarnation,
    ];
    // @ts-expect-error only a call's start names the call
    const call: string = event.call;
    if (event._tag === "CallStarted") {
      const named: string = event.call;
      return [ids, named] as const;
    }
    if (event._tag === "IncarnationEnded") {
      const reason: Frond.ReadError["_tag"] | string = event.reason;
      return [ids, reason] as const;
    }
    if (event._tag === "LiveEnded") {
      const end: Frond.WorkEnd = event.end;
      const run: number = event.run;
      return [ids, end, run] as const;
    }
    if (event._tag === "CloseEnded") {
      const end: Frond.WorkEnd = event.end;
      return [ids, end] as const;
    }
    return [ids, call] as const;
  });
  const sink: Frond.Sink = {
    name: "log",
    capacity: 16,
    receive: (event) => Effect.sync(() => event.seq),
  };
  const failing: Frond.Sink = { name: "failing", receive: () => Effect.fail("any failure") };
  const batched: Frond.Sink = {
    name: "batched",
    // @ts-expect-error a sink receives one event at a time, not a batch
    receive: (_events: ReadonlyArray<unknown>) => Effect.void,
  };
  // @ts-expect-error a sink's receive answers an Effect
  const plain: Frond.Sink = { name: "plain", receive: () => undefined };
  // @ts-expect-error a sink is named
  const nameless: Frond.Sink = { receive: () => Effect.void };
  const died: Frond.WorkEnd = "Defect";
  // @ts-expect-error a work end is one of four
  const unknownEnd: Frond.WorkEnd = "Rejected";
  // @ts-expect-error a recover that never ran is `NotRun`
  const skipped: Frond.RecoverEnd = "Skipped";
  const options: Frond.RuntimeOptions = {
    closeTimeout: "unbounded",
    realm: Realm.make(),
    sinks: [sink, failing],
  };
  return [names, options, batched, plain, nameless, died, unknownEnd, skipped] as const;
};
