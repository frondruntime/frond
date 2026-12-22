// The runtime's spans, read through a tracer placed in the context the runtime is started in: one
// span per acquire, call body, live run, close, workflow program and recover, each named for its
// work, with the ids its events carry, and the runtime's id.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Effect, Exit, Fiber, Option, Stream, Tracer } from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { run, turns } from "./runtimeTestFixtures";

type RuntimeEvent = Frond.RuntimeEvent;

/**
 * A runtime started inside a span of the host's, in a context holding a tracer that keeps every
 * span it makes, with its events recorded from the start and its reports collected.
 */
const traced = () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const failures: Array<unknown> = [];
  const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
  const runtime = Effect.runSync(
    Effect.withSpan(
      Effect.provideService(
        makeRuntime({ closeTimeout: "unbounded", realm: Realm.make(), scheduler }),
        Tracer.Tracer,
        tracer
      ),
      "host"
    )
  );
  const recording = Effect.runSync(
    Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
  );
  return { runtime, spans, failures, recording, tracer };
};

/** A span as a test compares it: its name and its attributes. */
const described = (span: Tracer.Span) => ({
  name: span.name,
  attributes: Object.fromEntries(span.attributes),
});

/** The span each start event's work must have, by the fields the event carries. */
const expectedOf = (runtimeId: string, event: RuntimeEvent) => {
  if (event._tag === "WorkflowStarted") {
    return {
      name: "Frond.workflow",
      attributes: {
        "frond.runtime.id": runtimeId,
        "frond.workflow": event.workflow,
        "frond.workflow.run": event.run,
      },
    };
  }
  if (!("node" in event)) {
    return undefined;
  }
  const at = {
    "frond.runtime.id": runtimeId,
    "frond.node": event.node,
    "frond.incarnation": event.incarnation,
  };
  switch (event._tag) {
    case "AcquireStarted":
      return { name: "Frond.acquire", attributes: { ...at, "frond.job": event.job } };
    case "CallStarted":
      return {
        name: "Frond.call",
        attributes: { ...at, "frond.job": event.job, "frond.call": event.call },
      };
    case "LiveStarted":
      return { name: "Frond.live", attributes: { ...at, "frond.live.run": event.run } };
    case "CloseStarted":
      return { name: "Frond.close", attributes: { ...at, "frond.job": event.job } };
    default:
      return undefined;
  }
};

const byText = <T>(items: ReadonlyArray<T>): ReadonlyArray<T> =>
  [...items].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

/** The spans the work of `events` must have, in no particular order. */
const expectedSpans = (runtimeId: string, events: ReadonlyArray<RuntimeEvent>) =>
  byText(events.flatMap((event) => expectedOf(runtimeId, event) ?? []));

const exitOf = (span: Tracer.Span): Exit.Exit<unknown, unknown> | undefined =>
  span.status._tag === "Ended" ? span.status.exit : undefined;

const named = (spans: ReadonlyArray<Tracer.Span>, name: string): ReadonlyArray<Tracer.Span> =>
  spans.filter((span) => span.name === name);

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
      refuse: Frond.Operation(
        function* () {
          return yield* Effect.fail("refused");
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      crash: Frond.Operation(
        function* () {
          return yield* Effect.die(new Error("crashed"));
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

describe("the runtime's id", () => {
  test("is runtime_<n>_<6 hex>, one per runtime, counted across the process", async () => {
    const first = traced().runtime;
    const second = traced().runtime;
    const shape = /^runtime_(\d+)_[0-9a-f]{6}$/;
    expect(first.id).toMatch(shape);
    expect(second.id).toMatch(shape);
    expect(first.id).not.toBe(second.id);
    const count = (id: string): number => Number(shape.exec(id)?.[1]);
    expect(count(second.id)).toBe(count(first.id) + 1);
    await run(first.stop);
    await run(second.stop);
  });

  test("is not carried on events", async () => {
    const { runtime, recording } = traced();
    await run(runtime.handle(Ledger).read);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(runtime.id);
  });
});

describe("the runtime's spans", () => {
  test("wrap each acquire, call, live run and close, with the ids their events carry", async () => {
    const { runtime, spans, failures, recording } = traced();
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    expect(await run(ledger.operations.save(1))).toBe(1);
    await run(ledger.evict);
    await run(turns);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(byText(spans.map(described))).toEqual(expectedSpans(runtime.id, events));
    expect(spans.map((span) => span.name).sort()).toEqual([
      "Frond.acquire",
      "Frond.call",
      "Frond.close",
      "Frond.live",
    ]);
    expect(spans.every((span) => span.status._tag === "Ended")).toBe(true);
    expect(failures).toEqual([]);
  });

  test("are roots, not children of the span the runtime was started in", async () => {
    const { runtime, spans } = traced();
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    await run(turns);
    await run(ledger.operations.save(1));
    await run(runtime.stop);
    expect(spans.length).toBe(4);
    for (const span of spans) {
      expect({ name: span.name, parent: Option.isNone(span.parent) }).toEqual({
        name: span.name,
        parent: true,
      });
    }
  });

  test("hang a call's span off the span current where the call was made", async () => {
    const { runtime, spans } = traced();
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    const caller = await run(
      Effect.withSpan(
        Effect.gen(function* () {
          const span = yield* Effect.currentSpan;
          yield* ledger.operations.save(1);
          return span;
        }),
        "click"
      )
    );
    await run(runtime.stop);
    const [call] = named(spans, "Frond.call");
    expect(Option.getOrUndefined(call?.parent ?? Option.none())).toBe(caller);
  });

  test("hang a refresh's span off the span current where the refresh was made", async () => {
    const { runtime, spans, recording } = traced();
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
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    const caller = await run(
      Effect.withSpan(
        Effect.gen(function* () {
          const span = yield* Effect.currentSpan;
          yield* feed.refresh({ page: 2 });
          return span;
        }),
        "paging"
      )
    );
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(byText(spans.map(described))).toEqual(expectedSpans(runtime.id, events));
    const [call] = named(spans, "Frond.call");
    expect(call?.attributes.get("frond.call")).toBe("refresh");
    expect(Option.getOrUndefined(call?.parent ?? Option.none())).toBe(caller);
  });

  test("hang a dependency's call off the acquire span of the dependent that made it", async () => {
    const { runtime, spans } = traced();
    class Shop extends Frond.Node(
      {
        name: "Shop",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* ctx.dependencies.ledger.operations.save(2);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Shop).read)).result).toBe(2);
    await run(runtime.stop);
    const [acquire] = named(spans, "Frond.acquire").filter(
      (span) => span.attributes.get("frond.node") === "Shop"
    );
    const [call] = named(spans, "Frond.call");
    expect(acquire).toBeDefined();
    expect(Option.getOrUndefined(call?.parent ?? Option.none())).toBe(acquire);
  });

  test("end a call's span without the success value and preserve failures and defects", async () => {
    const { runtime, spans } = traced();
    const ledger = runtime.handle(Ledger);
    expect(await run(ledger.operations.save(1))).toBe(1);
    await run(Effect.exit(ledger.operations.refuse()));
    await run(Effect.exit(ledger.operations.crash()));
    await run(runtime.stop);
    const calls = named(spans, "Frond.call").map((span) => ({
      call: span.attributes.get("frond.call"),
      exit: exitOf(span),
    }));
    expect(calls.map(({ call }) => call)).toEqual(["save", "refuse", "crash"]);
    const [saved, refused, crashed] = calls.map(({ exit }) => exit);
    expect(saved).toEqual(Exit.void);
    expect(refused !== undefined && Exit.isFailure(refused) && Cause.hasFails(refused.cause)).toBe(
      true
    );
    expect(crashed !== undefined && Exit.isFailure(crashed) && Cause.hasDies(crashed.cause)).toBe(
      true
    );
  });

  test("end a successful acquire span without retaining the node", async () => {
    const { runtime, spans } = traced();
    const node = await run(runtime.handle(Ledger).read);
    await run(runtime.stop);
    expect(node).toBeInstanceOf(Ledger);
    expect(node.result).toBe("ledger");
    expect(named(spans, "Frond.acquire").map(exitOf)).toEqual([Exit.void]);
  });

  test("end an acquire's span with its exit: failure and defect", async () => {
    const { runtime, spans } = traced();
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
    const [refused, crashed] = named(spans, "Frond.acquire").map(exitOf);
    expect(refused !== undefined && Exit.isFailure(refused) && Cause.hasFails(refused.cause)).toBe(
      true
    );
    expect(crashed !== undefined && Exit.isFailure(crashed) && Cause.hasDies(crashed.cause)).toBe(
      true
    );
  });

  test("end a live run's span with the cause its body died of", async () => {
    const { runtime, spans, failures } = traced();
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
    const [live] = named(spans, "Frond.live");
    const exit = live === undefined ? undefined : exitOf(live);
    expect(exit !== undefined && Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(failures).toEqual([defect]);
  });

  test("end a live run's span interrupted when its incarnation ends", async () => {
    const { runtime, spans } = traced();
    await run(runtime.handle(Ledger).read);
    await run(turns);
    await run(runtime.stop);
    const [live] = named(spans, "Frond.live");
    const exit = live === undefined ? undefined : exitOf(live);
    expect(exit !== undefined && Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
      true
    );
  });

  test("end a close's span once the close ends, though a finalizer died", async () => {
    const { runtime, spans, failures } = traced();
    const defect = new Error("finalizer died");
    class Leaky extends Frond.Node(
      {
        name: "Leaky",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.die(defect));
            return "leaky";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Leaky).read);
    await run(runtime.stop);
    const [close] = named(spans, "Frond.close");
    expect(close?.status._tag).toBe("Ended");
    expect(failures).toEqual([defect]);
  });

  test("end every close's span without a value, whether or not a finalizer died", async () => {
    const { runtime, spans, failures, recording } = traced();
    const defect = new Error("finalizer died");
    class Till extends Frond.Node(
      {
        name: "Till",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            yield* Effect.addFinalizer(() => Effect.die(defect));
            return ctx.dependencies.ledger.result;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Till).read);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    expect(named(spans, "Frond.close").map(exitOf)).toEqual([Exit.void, Exit.void]);
    const ends = events.flatMap((event) =>
      event._tag === "CloseEnded" ? [{ node: event.node, end: event.end }] : []
    );
    expect(byText(ends)).toEqual([
      { node: "Ledger", end: "Success" },
      { node: "Till", end: "Defect" },
    ]);
    expect(failures).toEqual([defect]);
  });

  test("carry no key, params, input or result from a node's work", async () => {
    const { runtime, spans } = traced();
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
            return yield* Effect.succeed(`secret-result ${ctx.key.token}`);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            return yield* Effect.succeed(ctx.result);
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          return yield* Effect.succeed(ctx.result);
        }),
        operations: {
          open: Frond.Operation(
            function* (ctx, input: string) {
              return yield* Effect.succeed(`${ctx.result} ${input}`);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const vault = runtime.handle(Vault, { token: "secret-key" });
    await run(vault.read);
    expect(await run(vault.operations.open("secret-input"))).toBe(
      "secret-result secret-key secret-input"
    );
    await run(vault.refresh({ filter: "secret-refresh" }));
    await run(runtime.stop);
    expect(spans.length).toBe(6);
    expect(JSON.stringify(spans.map(described))).not.toContain("secret");
    expect({
      call: named(spans, "Frond.call").map(exitOf),
      live: named(spans, "Frond.live").map(exitOf),
      close: named(spans, "Frond.close").map(exitOf),
    }).toEqual({
      call: [Exit.void, Exit.void],
      live: [Exit.void, Exit.void],
      close: [Exit.void],
    });
  });

  test("open no span in a runtime whose context holds no tracer of the host's", async () => {
    const scheduler = Effect.runSync(makeScheduler(() => undefined));
    const runtime = Effect.runSync(
      makeRuntime({ closeTimeout: "unbounded", realm: Realm.make(), scheduler })
    );
    const seen: Array<string> = [];
    const note = Effect.map(Effect.option(Effect.currentSpan), (span) => {
      seen.push(Option.isSome(span) ? span.value.name : "none");
    });
    class Plain extends Frond.Node(
      {
        name: "Plain",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* note;
            return yield* Effect.succeed("plain");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          touch: Frond.Operation(
            function* () {
              yield* note;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const plain = runtime.handle(Plain);
    await run(plain.read);
    await run(plain.operations.touch());
    await run(runtime.stop);
    expect(seen).toEqual(["none", "none"]);
  });

  test("wrap a workflow's program, and a recover after a failure, with the run's ids", async () => {
    const { runtime, spans, recording } = traced();
    const ledger = runtime.handle(Ledger);
    const Save = Frond.Workflow.define({
      name: "save",
      program: (runtime) => {
        const handle = runtime.handle(Ledger);
        return Effect.andThen(handle.operations.save(1), handle.read);
      },
      recover: () => Effect.void,
    });
    const Refuse = Frond.Workflow.define({
      name: "refuse",
      program: () => ledger.operations.refuse(),
      recover: (_cause, runtime) => runtime.handle(Ledger).read,
    });
    expect(await run(runtime.workflow(Save))).toBe(await run(ledger.read));
    await run(Effect.exit(runtime.workflow(Refuse)));
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    const recovered = named(spans, "Frond.recover");
    expect(byText(spans.filter((span) => span.name !== "Frond.recover").map(described))).toEqual(
      expectedSpans(runtime.id, events)
    );
    expect(recovered.map(described)).toEqual([
      {
        name: "Frond.recover",
        attributes: {
          "frond.runtime.id": runtime.id,
          "frond.workflow": "refuse",
          "frond.workflow.run": 2,
        },
      },
    ]);
    const workflows = named(spans, "Frond.workflow");
    // Each run is a root; the calls its program makes hang off it.
    for (const span of [...workflows, ...recovered]) {
      expect(Option.isNone(span.parent)).toBe(true);
    }
    const calls = named(spans, "Frond.call");
    expect(calls.map((span) => Option.getOrUndefined(span.parent))).toEqual([...workflows]);
    const [saved, refused] = workflows.map(exitOf);
    expect({ saved, recovered: recovered.map(exitOf) }).toEqual({
      saved: Exit.void,
      recovered: [Exit.void],
    });
    expect(refused !== undefined && Exit.isFailure(refused) && Cause.hasFails(refused.cause)).toBe(
      true
    );
    expect(spans.every((span) => span.status._tag === "Ended")).toBe(true);
  });

  test("open no workflow span in a runtime with no tracer of the host's", async () => {
    const scheduler = Effect.runSync(makeScheduler(() => undefined));
    const runtime = Effect.runSync(
      makeRuntime({ closeTimeout: "unbounded", realm: Realm.make(), scheduler })
    );
    const seen: Array<string> = [];
    const note = Effect.map(Effect.option(Effect.currentSpan), (span) => {
      seen.push(Option.isSome(span) ? span.value.name : "none");
    });
    const Noted = Frond.Workflow.define({
      name: "noted",
      program: () =>
        Effect.andThen(note, Effect.fail({ _tag: "Interrupted", reason: "Evicted" } as const)),
      recover: () => note,
    });
    await run(Effect.exit(runtime.workflow(Noted)));
    await run(runtime.stop);
    expect(seen).toEqual(["none", "none"]);
  });

  for (const where of ["starts", "ends"] as const) {
    test(`end a close whose span throws as it ${where}, so the next read reaches a new incarnation`, async () => {
      const tracer = Tracer.make({
        span: (options) => {
          if (where === "starts" && options.name === "Frond.close") {
            throw new Error("tracer down");
          }
          const span = new Tracer.NativeSpan(options);
          if (where === "ends" && options.name === "Frond.close") {
            span.end = () => {
              throw new Error("tracer down");
            };
          }
          return span;
        },
      });
      const failures: Array<unknown> = [];
      const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
      const runtime = Effect.runSync(
        Effect.provideService(
          makeRuntime({ realm: Realm.make(), scheduler, closeTimeout: "unbounded" }),
          Tracer.Tracer,
          tracer
        )
      );
      const released: Array<number> = [];
      let incarnations = 0;
      class Socket extends Frond.Node(
        {
          name: "Socket",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<number>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              incarnations += 1;
              const mine = incarnations;
              yield* Effect.addFinalizer(() => Effect.sync(() => released.push(mine)));
              return mine;
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const socket = runtime.handle(Socket);
      await run(socket.read);
      await run(socket.evict);
      expect(
        (await run(Effect.timeoutOption(socket.read, 1000))).pipe(Option.map((read) => read.result))
      ).toEqual(Option.some(2));
      expect(released).toEqual([1]);
      await run(runtime.stop);
      expect(failures.map((failure) => (failure as Error).message)).toContain("tracer down");
    });
  }
});
