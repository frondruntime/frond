import { heapStats } from "bun:jsc";
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Logger,
  References,
  Scheduler,
  Scope,
} from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { Testing } from "../../src/testing";
import { readyResult } from "../readyResult";
import { host, run, turns } from "./runtimeTestFixtures";

// A symbol a key type names; only its type is read, so it needs no value.
declare const symbolKey: unique symbol;

const stateOf = <A>(realm: Realm, handle: Frond.Handle<A>): Frond.State<unknown> =>
  readyResult(Realm.untracked(realm, (read) => read(handle.state)));

/** Signals once the scope it runs in closes. */
const released = (signal: Deferred.Deferred<void>): Effect.Effect<void, never, Scope.Scope> =>
  Effect.addFinalizer(() => Deferred.succeed(signal, undefined));

/** Lets the host's timers run and collects garbage, a few rounds, so unreachable objects go. */
const collectGarbage = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    Bun.gc(true);
  }
  await new Promise((resolve) => setTimeout(resolve, 2));
};

describe("a node on a runtime", () => {
  test("its state goes Idle, Pending, Ready, and a read answers the value", async () => {
    const { realm, runtime, failures } = host();
    const gate = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ seats: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(gate);
            return { seats: 4 };
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Idle" });

    const reader = Effect.runFork(desk.read);
    await run(turns);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Pending" });

    Deferred.doneUnsafe(gate, Exit.void);
    expect((await run(Fiber.join(reader))).result).toEqual({ seats: 4 });
    expect(stateOf(realm, desk)).toEqual({ _tag: "Ready", value: { seats: 4 } });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a class has one handle per runtime, and two runtimes keep apart", async () => {
    const realm = Realm.make();
    const first = host(realm);
    const second = host(realm);
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(first.runtime.handle(Desk)).toBe(first.runtime.handle(Desk));
    expect(first.runtime.handle(Desk)).not.toBe(second.runtime.handle(Desk));

    expect((await run(first.runtime.handle(Desk).read)).result).toBe(1);
    expect((await run(first.runtime.handle(Desk).read)).result).toBe(1);
    expect((await run(second.runtime.handle(Desk).read)).result).toBe(2);
    await run(Effect.all([first.runtime.stop, second.runtime.stop]));
    expect([...first.failures, ...second.failures]).toEqual([]);
  });

  test("a failed acquire leaves the state Failed, and a read fails with it", async () => {
    const { realm, runtime, failures } = host();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("no desk" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    const exit = await run(Effect.exit(desk.read));
    expect(exit).toEqual(Exit.fail({ _tag: "Failed", failure: "no desk" }));
    expect(stateOf(realm, desk)).toEqual({ _tag: "Failed", failure: "no desk" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("evict releases the incarnation, and the next read acquires again", async () => {
    const { runtime, failures } = host();
    const signals: Array<Deferred.Deferred<void>> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            const signal = Deferred.makeUnsafe<void>();
            signals.push(signal);
            yield* released(signal);
            return signals.length;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect((await run(desk.read)).result).toBe(1);
    await run(desk.evict);
    // The evict answers once stepped; its close runs on, so wait for the finalizer itself.
    await run(Deferred.await(signals[0] as Deferred.Deferred<void>));
    expect((await run(desk.read)).result).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("retry", () => {
  test("a retry of a failed node starts a new attempt with no reader, and its value lands", async () => {
    const { realm, runtime, failures } = host();
    const gate = Deferred.makeUnsafe<void>();
    let attempts = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              return yield* Effect.fail("no desk" as const);
            }
            yield* Deferred.await(gate);
            return attempts;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await run(Effect.exit(desk.read))).toEqual(
      Exit.fail({ _tag: "Failed", failure: "no desk" })
    );
    // A read of a failed node answers the failure and starts nothing.
    expect(await run(Effect.exit(desk.read))).toEqual(
      Exit.fail({ _tag: "Failed", failure: "no desk" })
    );
    await run(turns);
    expect(attempts).toBe(1);

    await run(desk.retry);
    // The retry answers once stepped: the new attempt is under way, and no reader waits on it.
    await run(turns);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Pending" });
    Deferred.doneUnsafe(gate, Exit.void);
    await run(turns);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Ready", value: 2 });
    expect((await run(desk.read)).result).toBe(2);
    expect(attempts).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry while the failed attempt still closes acquires once the close ends", async () => {
    const { realm, runtime, failures } = host();
    const closeGate = Deferred.makeUnsafe<void>();
    let attempts = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              yield* Effect.addFinalizer(() => Deferred.await(closeGate));
              return yield* Effect.fail("no desk" as const);
            }
            return attempts;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await run(Effect.exit(desk.read))).toEqual(
      Exit.fail({ _tag: "Failed", failure: "no desk" })
    );
    await run(desk.retry);
    await run(turns);
    // No attempt starts while the failed one's scope is still open, and a closing node shows Idle.
    expect(stateOf(realm, desk)).toEqual({ _tag: "Idle" });
    expect(attempts).toBe(1);
    Deferred.doneUnsafe(closeGate, Exit.void);
    await run(turns);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Ready", value: 2 });
    expect(attempts).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry of a node that died starts a new attempt", async () => {
    const { runtime, failures } = host();
    let attempts = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              return yield* Effect.die("desk defect");
            }
            return yield* Effect.succeed(attempts);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await run(Effect.exit(desk.read))).toEqual(
      Exit.fail({ _tag: "Defect", defect: "desk defect" })
    );
    await run(desk.retry);
    expect((await run(desk.read)).result).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry of a node that has not failed does nothing, so a second click keeps the value", async () => {
    const { realm, runtime, failures } = host();
    let attempts = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              return yield* Effect.fail("no desk" as const);
            }
            return attempts;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Idle extends Frond.Node(
      {
        name: "Idle",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 100;
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(Effect.exit(desk.read));
    await run(turns);
    await run(desk.retry);
    expect((await run(desk.read)).result).toBe(2);
    await run(desk.retry);
    await run(turns);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Ready", value: 2 });
    const idle = runtime.handle(Idle);
    await run(idle.retry);
    await run(turns);
    expect(stateOf(realm, idle)).toEqual({ _tag: "Idle" });
    expect(attempts).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry once stop began answers and starts nothing", async () => {
    const { runtime, failures } = host();
    let attempts = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            return yield* Effect.fail("no desk" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Later extends Frond.Node(
      {
        name: "Later",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(Effect.exit(desk.read));
    await run(runtime.stop);
    await run(desk.retry);
    await run(runtime.handle(Later).retry);
    await run(turns);
    expect(attempts).toBe(1);
    expect(failures).toEqual([]);
  });
});

describe("a handle", () => {
  test("a spread copy of it holds every member and reads the node", async () => {
    const { realm, runtime, failures } = host();
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.params.page);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          bump: Frond.Operation(
            function* (ctx) {
              return yield* Effect.succeed(ctx.result + 1);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
      }
    ) {}
    const copy = { ...runtime.handle(Counter) };

    expect(Object.keys(copy).sort()).toEqual(
      [
        "aimedParams",
        "busy",
        "evict",
        "landedAt",
        "operations",
        "params",
        "read",
        "refresh",
        "refreshState",
        "retry",
        "revision",
        "state",
        "validity",
      ].sort()
    );
    expect((await run(copy.read)).result).toBe(1);
    expect(await run(copy.operations.bump())).toBe(2);
    await run(copy.refresh({ page: 3 }));
    expect(Realm.untracked(realm, (read) => read(copy.params))).toEqual({ page: 3 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is an address: taking one makes no instance, and its first read makes one", async () => {
    const { realm, runtime, failures } = host();
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const rows = Array.from({ length: 100 }, (_, id) => runtime.handle(Row, { id }));
    expect(runtime.inspect()).toEqual([]);
    expect(stateOf(realm, rows[7] as Frond.Handle<{ readonly result: number }>)).toEqual({
      _tag: "Idle",
    });
    expect(runtime.inspect()).toEqual([]);

    expect((await run((rows[7] as Frond.Handle<{ readonly result: number }>).read)).result).toBe(7);
    expect(runtime.inspect().map((entry) => entry.key)).toEqual([{ id: 7 }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("nobody holds is forgotten with its key, when the key has no instance", async () => {
    const { runtime, failures } = host();
    let finalized = 0;
    const registry = new FinalizationRegistry<number>(() => {
      finalized += 1;
    });
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const take = (count: number) => {
      for (let id = 0; id < count; id += 1) {
        registry.register(runtime.handle(Row, { id }), id);
      }
    };
    take(200);
    for (let round = 0; round < 20 && finalized < 200; round += 1) {
      await run(turns);
      await new Promise((resolve) => setTimeout(resolve, 1));
      Bun.gc(true);
    }

    expect(finalized).toBe(200);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
  // The real clock and Bun.gc: the handle must be collected for its key to lose it.
  test("whose state a watcher holds follows its key after the handle is collected", async () => {
    const { realm, runtime, failures } = host();
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const key = { id: "a" };
    const state = runtime.handle(Row, key).state;
    const seen: Array<string> = [];
    const unwatch = Realm.watch(
      realm,
      (read) => read(state)._tag,
      (tag) => {
        seen.push(tag);
      }
    );
    try {
      await collectGarbage();
      await run(runtime.handle(Row, key).read);
      expect(seen).toEqual(["Pending", "Ready"]);
    } finally {
      unwatch();
      await run(runtime.stop);
    }
    expect(failures).toEqual([]);
  });

  // The real clock and Bun.gc: what the runtime keeps of a handle goes only once it is collected.
  test("of a key read, evicted and dropped leaves the runtime keeping no more than its sweep allows", async () => {
    const { runtime, failures } = host();
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    // The runtime keeps a weak reference per key it handed a handle for, and sweeps the dead ones
    // once it holds more than twice the live ones it kept at the last sweep, and never fewer
    // than 64. Each round holds at most `round` handles alive at once, so what it keeps stays
    // under the 64 a sweep always allows, plus twice a round, plus the round being taken.
    const round = 100;
    const bound = 64 + 3 * round;
    const weakReferences = () => heapStats().objectTypeCounts["WeakRef"] ?? 0;
    await collectGarbage();
    const baseline = weakReferences();
    let most = 0;
    for (let at = 0; at < 30; at += 1) {
      const rows = Array.from({ length: round }, (_, offset) =>
        runtime.handle(Row, { id: at * round + offset })
      );
      await run(Effect.forEach(rows, (row) => row.read, { discard: true }));
      await run(Effect.forEach(rows, (row) => row.evict, { discard: true }));
      rows.length = 0;
      await collectGarbage();
      most = Math.max(most, weakReferences() - baseline);
    }
    expect(runtime.inspect()).toEqual([]);
    expect(most).toBeLessThanOrEqual(bound);
    await run(runtime.stop);
    expect(failures).toEqual([]);
    // Thirty rounds of a full collection on the real clock take 3.5 to 5 seconds on CI, at
    // Bun's default limit of 5.
  }, 30_000);
});

describe("a keyed node", () => {
  test("equal keys share one handle and one instance, and each other key acquires its own", async () => {
    const { runtime, failures } = host();
    const acquired: Array<unknown> = [];
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{
          readonly shopId: string;
          readonly region?: string | undefined;
        }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired.push(ctx.key);
            return yield* Effect.succeed(`orders of ${ctx.key.shopId}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const first = runtime.handle(Orders, { shopId: "a", region: "eu" });
    expect(runtime.handle(Orders, { region: "eu", shopId: "a" })).toBe(first);
    const other = runtime.handle(Orders, { shopId: "b" });
    expect(other).not.toBe(first);
    // An undefined field is no field: the key names the same instance as the one without it.
    expect(runtime.handle(Orders, { shopId: "b", region: undefined })).toBe(other);

    expect((await run(first.read)).result).toBe("orders of a");
    expect((await run(runtime.handle(Orders, { shopId: "a", region: "eu" }).read)).result).toBe(
      "orders of a"
    );
    expect((await run(other.read)).result).toBe("orders of b");
    expect(acquired).toEqual([{ region: "eu", shopId: "a" }, { shopId: "b" }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a key whose getter reads another shop the second time leaves the handle an equal key has", async () => {
    const { runtime, failures } = host();
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`orders of ${ctx.key.shopId}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let reads = 0;
    const shifting = {
      get shopId() {
        reads += 1;
        return reads === 1 ? "a" : "b";
      },
    };
    const first = runtime.handle(Orders, { shopId: "b" });
    runtime.handle(Orders, shifting);
    expect(runtime.handle(Orders, { shopId: "b" })).toBe(first);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("hands its acquire and each operation body a frozen copy of the key", async () => {
    const { runtime, failures } = host();
    const seen: Array<unknown> = [];
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shop: { readonly id: string } }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            seen.push(ctx.key);
            return yield* Effect.succeed(ctx.key.shop.id);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          shopOf: Frond.Operation(
            function* (ctx) {
              seen.push(ctx.key);
              return yield* Effect.succeed(ctx.key.shop.id);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const given = { shop: { id: "a" } };
    const orders = runtime.handle(Orders, given);
    given.shop.id = "changed";
    expect((await run(orders.read)).result).toBe("a");
    expect(await run(orders.operations.shopOf())).toBe("a");
    expect(seen).toEqual([{ shop: { id: "a" } }, { shop: { id: "a" } }]);
    expect(seen[0]).toBe(seen[1]);
    expect(Object.isFrozen(seen[0])).toBe(true);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a key that is not plain data throws a TypeError from handle", async () => {
    const { runtime, failures } = host();
    class Schedule extends Frond.Node(
      {
        name: "Schedule",
        key: Frond.Key.structure<{ readonly day: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.day);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    // A Date's fields are not its value: every Date would name one instance.
    const dated = { day: new Date(0) } as unknown as { readonly day: string };
    expect(() => runtime.handle(Schedule, dated)).toThrow(TypeError);
    expect(() => runtime.handle(Schedule, dated)).toThrow("key.day");
    expect((await run(runtime.handle(Schedule, { day: "monday" }).read)).result).toBe("monday");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("every field of a key names the instance: keys that differ in any field name two instances", async () => {
    const { runtime, failures } = host();
    const acquired: Array<unknown> = [];
    class Quote extends Frond.Node(
      {
        name: "Quote",
        key: Frond.Key.structure<{ readonly symbol: string; readonly locale: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired.push(ctx.key);
            return yield* Effect.succeed(`${ctx.key.symbol} in ${ctx.key.locale}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const english = runtime.handle(Quote, { symbol: "btc", locale: "en" });
    expect(runtime.handle(Quote, { locale: "en", symbol: "btc" })).toBe(english);
    const german = runtime.handle(Quote, { symbol: "btc", locale: "de" });
    expect(german).not.toBe(english);
    expect((await run(german.read)).result).toBe("btc in de");
    expect((await run(english.read)).result).toBe("btc in en");
    expect(acquired).toEqual([
      { symbol: "btc", locale: "de" },
      { symbol: "btc", locale: "en" },
    ]);
    expect(runtime.inspect().map(({ keyText }) => keyText)).toEqual([
      '{"locale":"de","symbol":"btc"}',
      '{"locale":"en","symbol":"btc"}',
    ]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an evict ends the instance of its key and leaves another key's Ready", async () => {
    const { realm, runtime, failures } = host();
    const signals = new Map<string, Deferred.Deferred<void>>();
    let acquires = 0;
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            const signal = Deferred.makeUnsafe<void>();
            signals.set(ctx.key.shopId, signal);
            yield* released(signal);
            acquires += 1;
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const a = runtime.handle(Orders, { shopId: "a" });
    const b = runtime.handle(Orders, { shopId: "b" });
    expect((await run(a.read)).result).toBe(1);
    expect((await run(b.read)).result).toBe(2);
    await run(a.evict);
    await run(Deferred.await(signals.get("a") as Deferred.Deferred<void>));
    expect(stateOf(realm, a)).toEqual({ _tag: "Idle" });
    expect(stateOf(realm, b)).toEqual({ _tag: "Ready", value: 2 });
    expect((await run(a.read)).result).toBe(3);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("stop releases every key's instance, and a key first taken after stop answers Stopped", async () => {
    const { runtime, failures } = host();
    const releasedKeys: Array<string> = [];
    let acquires = 0;
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquires += 1;
            yield* Effect.addFinalizer(() => Effect.sync(() => releasedKeys.push(ctx.key.shopId)));
            return yield* Effect.succeed(ctx.key.shopId);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Orders, { shopId: "a" }).read);
    await run(runtime.handle(Orders, { shopId: "b" }).read);
    await run(runtime.stop);
    expect(releasedKeys.toSorted()).toEqual(["a", "b"]);

    const late = runtime.handle(Orders, { shopId: "c" });
    expect(runtime.handle(Orders, { shopId: "c" })).toBe(late);
    expect(await run(Effect.flip(late.read))).toEqual({ _tag: "Interrupted", reason: "Stopped" });
    expect(acquires).toBe(2);
    expect(failures).toEqual([]);
  });
});

describe("stop", () => {
  test("releases every node, and a later read answers Stopped without acquiring", async () => {
    const { realm, runtime, failures } = host();
    const signal = Deferred.makeUnsafe<void>();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            yield* released(signal);
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect((await run(desk.read)).result).toBe(1);
    await run(runtime.stop);
    expect(Deferred.isDoneUnsafe(signal)).toBe(true);

    const stopped: Exit.Exit<never, Frond.ReadError<never>> = Exit.fail({
      _tag: "Interrupted",
      reason: "Stopped",
    });
    expect(await run(Effect.exit(desk.read))).toEqual(stopped);
    expect(await run(Effect.exit(desk.evict))).toEqual(Exit.void);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Idle" });
    expect(acquires).toBe(1);
    expect(failures).toEqual([]);
  });

  test("a class first taken after stop gets a handle that answers Stopped, and nothing throws", async () => {
    const { realm, runtime, failures } = host();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.stop);
    const desk = runtime.handle(Desk);
    expect(runtime.handle(Desk)).toBe(desk);
    expect(stateOf(realm, desk)).toEqual({ _tag: "Idle" });
    expect(await run(Effect.exit(desk.read))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect(acquires).toBe(0);
    expect(failures).toEqual([]);
  });

  test("a class first taken while stop runs its finalizers answers Stopped, and nothing throws", async () => {
    const { runtime, failures } = host();
    const hold = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Deferred.await(hold));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Chair extends Frond.Node(
      {
        name: "Chair",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(2);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Desk).read)).result).toBe(1);
    const stopping = Effect.runFork(runtime.stop);
    await run(turns);
    expect(stopping.pollUnsafe()).toBeUndefined();

    const chair = runtime.handle(Chair);
    expect(await run(Effect.exit(chair.read))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    Deferred.doneUnsafe(hold, Exit.void);
    await run(Fiber.join(stopping));
    expect(failures).toEqual([]);
  });

  test("every stop answers only once every close has ended", async () => {
    const { runtime, failures } = host();
    const hold = Deferred.makeUnsafe<void>();
    let closed = false;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() =>
              Effect.andThen(
                Deferred.await(hold),
                Effect.sync(() => {
                  closed = true;
                })
              )
            );
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Desk).read)).result).toBe(1);
    const first = Effect.runFork(runtime.stop);
    const second = Effect.runFork(runtime.stop);
    await run(turns);
    expect([first.pollUnsafe(), second.pollUnsafe()]).toEqual([undefined, undefined]);

    Deferred.doneUnsafe(hold, Exit.void);
    await run(Fiber.join(second));
    expect(closed).toBe(true);
    await run(Fiber.join(first));
    // A stop after the runtime stopped answers at once.
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  // An app that owns the realm in a scope, as `Realm.scoped()` does, disposes it as soon as `stop`
  // answers, so a job of the shutdown still to run would meet a disposed realm.
  test.each([
    ["one node", false],
    ["a node and its dependency", true],
  ] as const)("answers only once its last job has run, with %s read", async (_shape, chained) => {
    const lines: Array<unknown> = [];
    const logger = Logger.make(({ message, cause }) => {
      lines.push([message, Cause.squash(cause)]);
    });
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("socket");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`desk over ${ctx.dependencies.transport.result}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const read = await run(
      Effect.scoped(
        Effect.gen(function* () {
          const realm = yield* Realm.scoped();
          const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
          yield* Effect.addFinalizer(() => runtime.stop);
          return (yield* (chained ? runtime.handle(Desk) : runtime.handle(Transport)).read).result;
        })
      ).pipe(Effect.provide(Logger.layer([logger])))
    );
    expect(read).toBe(chained ? "desk over socket" : "socket");
    // A defect is logged from a task of its own, so the wait lets one land.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lines).toEqual([]);
  });

  // A request can still reach a node once `stop` answered: through a node the host kept, or one
  // queued behind an evict just before `stop` began, which keeps its instance until it runs. Its
  // job answers `Stopped` without entering the realm, which the host disposed.
  const logged = () => {
    const lines: Array<unknown> = [];
    const logger = Logger.make(({ message, cause }) => {
      lines.push([message, Cause.squash(cause)]);
    });
    return { lines, layer: Logger.layer([logger]) };
  };
  const stopped: Exit.Exit<never, Frond.ReadError<never>> = Exit.fail({
    _tag: "Interrupted",
    reason: "Stopped",
  });

  test("a call on a node kept past stop answers Stopped once the realm is disposed", async () => {
    const { lines, layer } = logged();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* () {
              return yield* Effect.succeed(2);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = await run(
      Effect.scoped(
        Effect.gen(function* () {
          const realm = yield* Realm.scoped();
          const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
          yield* Effect.addFinalizer(() => runtime.stop);
          return yield* runtime.handle(Desk).read;
        })
      ).pipe(Effect.provide(layer))
    );
    expect(await run(Effect.exit(desk.operations.book()))).toEqual(stopped);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lines).toEqual([]);
  });

  test("a read queued behind the evict that stop follows answers Stopped once the realm is disposed", async () => {
    const { lines, layer } = logged();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("down");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const reading = await run(
      Effect.scoped(
        Effect.gen(function* () {
          const realm = yield* Realm.scoped();
          const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
          yield* Effect.addFinalizer(() => runtime.stop);
          const desk = runtime.handle(Desk);
          yield* Effect.exit(desk.read);
          const evicting = yield* Effect.forkDetach(desk.evict);
          const reader = yield* Effect.forkDetach(Effect.exit(desk.read));
          yield* Fiber.join(evicting);
          return reader;
        })
      ).pipe(Effect.provide(layer))
    );
    expect(await run(Fiber.join(reading))).toEqual(stopped);
    expect(lines).toEqual([]);
  });

  test("a close past its limit leaves no write behind once stop answered", async () => {
    const { lines, layer } = logged();
    const entered = Deferred.makeUnsafe<void>();
    const opened = Deferred.makeUnsafe<void>();
    class Socket extends Frond.Node(
      {
        name: "Socket",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            // Opening the socket is the acquire half of acquireRelease, which no interrupt stops,
            // so the close runs past its limit until the test lets the socket open.
            return yield* Effect.acquireRelease(
              Effect.andThen(
                Deferred.succeed(entered, undefined),
                Effect.as(Deferred.await(opened), "socket")
              ),
              () => Effect.void
            );
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const realm = yield* Realm.scoped();
          const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "20 millis" });
          yield* Effect.addFinalizer(() => runtime.stop);
          yield* Effect.forkDetach(runtime.handle(Socket).read);
          yield* Deferred.await(entered);
        })
      ).pipe(Effect.provide(layer))
    );
    // `stop` answered and the realm is disposed; only now does the overrun's acquire end.
    Deferred.doneUnsafe(opened, Exit.void);
    await run(turns);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The overrun is reported, and nothing else is.
    expect(lines.map((line) => (line as [unknown, unknown])[1])).toEqual([
      expect.objectContaining({ _tag: "TimedOut" }),
    ]);
  });

  test("a read queued before stop never starts its acquire", async () => {
    const { runtime, failures } = host();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const reader = Effect.runFork(runtime.handle(Desk).read);
    const stopping = Effect.runFork(runtime.stop);
    await run(Fiber.join(stopping));
    expect(await run(Fiber.await(reader))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect(acquires).toBe(0);
    expect(failures).toEqual([]);
  });

  test("a stop in a Pending watcher keeps the acquire from starting", async () => {
    const { realm, runtime, failures } = host();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    const stops: Array<Fiber.Fiber<void>> = [];
    const unwatch = Realm.watch(
      realm,
      (read) => read(desk.state)._tag,
      (tag) => {
        if (tag === "Pending") {
          stops.push(Effect.runFork(runtime.stop));
        }
      }
    );
    const exit = await run(Effect.exit(desk.read));
    await run(runtime.stop);
    unwatch();
    expect(stops.length).toBe(1);
    expect(exit).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
    expect(acquires).toBe(0);
    expect(failures).toEqual([]);
  });

  test("an acquire already forked before stop never enters its body and answers Stopped", async () => {
    const realm = Realm.make();
    const failures: Array<unknown> = [];
    const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
    const posted: Array<string> = [];
    const runtime = Effect.runSync(
      makeRuntime({
        closeTimeout: "unbounded",
        realm,
        scheduler: {
          ...scheduler,
          post: (label, job, done) => {
            posted.push(label);
            scheduler.post(label, job, done);
          },
        },
      })
    );
    let acquires = 0;
    let postedDuringStop: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    const unwatch = Realm.watch(
      realm,
      (read) => read(desk.state)._tag,
      (tag) => {
        if (tag === "Pending") {
          const before = posted.length;
          Effect.runFork(runtime.stop);
          postedDuringStop = posted.slice(before);
        }
      }
    );
    const exit = await run(Effect.exit(desk.read));
    await run(runtime.stop);
    unwatch();
    expect(exit).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
    expect(acquires).toBe(0);
    // Interrupting the fiber on its first yield posts Settled synchronously, behind Dispose, and
    // the instance is disposed once.
    expect(postedDuringStop).toEqual(["Dispose", "Settled"]);
    expect(failures).toEqual([]);
  });

  for (const ending of ["evict", "stop from a Pending watcher"]) {
    test(`an acquire's interruption runs outside a job when ended by ${ending}`, async () => {
      const realm = Realm.make();
      const failures: Array<unknown> = [];
      const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
      const runtime = Effect.runSync(makeRuntime({ closeTimeout: "unbounded", realm, scheduler }));
      const entered = Deferred.makeUnsafe<void>();
      const interrupted = Deferred.makeUnsafe<void>();
      const running: Array<string | undefined> = [];
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<never>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.onInterrupt(
                Effect.andThen(Deferred.succeed(entered, undefined), Effect.never),
                () =>
                  Effect.gen(function* () {
                    running.push(scheduler.running());
                    yield* Deferred.succeed(interrupted, undefined);
                  })
              );
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const desk = runtime.handle(Desk);
      const reader = Effect.runFork(desk.read);
      await run(Deferred.await(entered));
      if (ending === "evict") {
        await run(desk.evict);
      } else {
        // Desk has entered its body; another node's Pending watcher stops it on a job's stack.
        class Chair extends Frond.Node(
          {
            name: "Chair",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<number>(),
          },
          {
            acquire: Frond.Acquire(
              function* () {
                return yield* Effect.succeed(2);
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
        const chair = runtime.handle(Chair);
        const unwatch = Realm.watch(
          realm,
          (read) => read(chair.state)._tag,
          (tag) => {
            if (tag === "Pending") {
              Effect.runFork(runtime.stop);
            }
          }
        );
        expect(await run(Effect.exit(chair.read))).toEqual(
          Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
        );
        unwatch();
      }
      await run(Deferred.await(interrupted));
      expect(running).toEqual([undefined]);
      expect(await run(Fiber.await(reader))).toEqual(
        Exit.fail({ _tag: "Interrupted", reason: ending === "evict" ? "Evicted" : "Stopped" })
      );
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  test("a reader pending when stop begins answers Stopped while another node closes", async () => {
    const { runtime, failures } = host();
    const finish = Deferred.makeUnsafe<void>();
    const hold = Deferred.makeUnsafe<void>();
    const entered = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(finish);
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Chair extends Frond.Node(
      {
        name: "Chair",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() =>
              Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(hold))
            );
            return 2;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const reader = Effect.runFork(runtime.handle(Desk).read);
    expect((await run(runtime.handle(Chair).read)).result).toBe(2);
    const stopping = Effect.runFork(runtime.stop);
    await run(Deferred.await(entered));
    Deferred.doneUnsafe(finish, Exit.void);
    await run(turns);
    expect(reader.pollUnsafe()).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
    Deferred.doneUnsafe(hold, Exit.void);
    await run(Fiber.join(stopping));
    expect(failures).toEqual([]);
  });

  test("a read answered while an evict's close runs answers Stopped once the dispose has stepped", async () => {
    const { runtime, failures } = host();
    const hold = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Deferred.await(hold));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const handle = runtime.handle(Desk);
    expect((await run(handle.read)).result).toBe(1);
    // The read's answer is delivered as a job queued behind the evict and the dispose, so the
    // cell is disposed, its close still running, when the answer reads it.
    const reader = Effect.runFork(handle.read);
    Effect.runFork(handle.evict);
    const stopping = Effect.runFork(runtime.stop);
    expect(await run(Fiber.await(reader))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    Deferred.doneUnsafe(hold, Exit.void);
    await run(Fiber.join(stopping));
    expect(failures).toEqual([]);
  });

  test("a finalizer that dies is reported, and stop still answers and releases the rest", async () => {
    const { runtime, failures } = host();
    const signal = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.die(new Error("leg broke")));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Chair extends Frond.Node(
      {
        name: "Chair",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* released(signal);
            return 2;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Desk).read)).result).toBe(1);
    expect((await run(runtime.handle(Chair).read)).result).toBe(2);
    await run(runtime.stop);
    await run(turns);
    expect(Deferred.isDoneUnsafe(signal)).toBe(true);
    expect(failures).toEqual([new Error("leg broke")]);
  });

  test("a stop whose caller is interrupted still releases every node", async () => {
    const { runtime, failures } = host();
    const hold = Deferred.makeUnsafe<void>();
    const signal = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* released(signal);
            yield* Effect.addFinalizer(() => Deferred.await(hold));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Desk).read)).result).toBe(1);
    const stopping = Effect.runFork(runtime.stop);
    await run(turns);
    await run(Fiber.interrupt(stopping));
    Deferred.doneUnsafe(hold, Exit.void);
    await run(Deferred.await(signal));
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("Frond.Runtime.start", () => {
  test("runs acquires and finalizers in the caller's context captured at start", async () => {
    const Region = Context.Reference("start-region", { defaultValue: () => "default" });
    const runtime = await run(
      Effect.gen(function* () {
        return yield* Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() });
      }).pipe(Effect.provideService(Region, "app"))
    );
    const finalizers: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            const scope = yield* Scope.Scope;
            yield* Scope.addFinalizer(
              scope,
              Effect.gen(function* () {
                finalizers.push(yield* Region);
              })
            );
            return yield* Region;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const { result: region } = await run(
      runtime.handle(Desk).read.pipe(Effect.provideService(Region, "reader"))
    );
    await run(runtime.stop.pipe(Effect.provideService(Region, "stopper")));
    expect(region).toBe("app");
    expect(finalizers).toEqual(["app"]);
  });

  test("runs operation and refresh bodies in the caller's context captured at start", async () => {
    const Region = Context.Reference("start-region", { defaultValue: () => "default" });
    const runtime = await run(
      Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }).pipe(
        Effect.provideService(Region, "app")
      )
    );
    const seen: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            seen.push(`refresh ${yield* Region}`);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* () {
              seen.push(`book ${yield* Region}`);
              return yield* Region;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const booked = await run(desk.operations.book().pipe(Effect.provideService(Region, "caller")));
    await run(desk.refresh().pipe(Effect.provideService(Region, "caller")));
    await run(runtime.stop);
    expect(booked).toBe("app");
    expect(seen).toEqual(["book app", "refresh app"]);
  });

  test("starts a runtime on the default scheduler", async () => {
    const realm = Realm.make();
    const runtime = await run(Frond.Runtime.start({ closeTimeout: "unbounded", realm }));
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("desk");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Desk).read)).result).toBe("desk");
    await run(runtime.stop);
  });

  test("logs a defect no call answers through the caller's logger instead of throwing", async () => {
    const died = new Error("socket closed");
    const logged = Promise.withResolvers<{ readonly level: string; readonly defect: unknown }>();
    const logger = Logger.make(({ logLevel, cause }) => {
      logged.resolve({ level: logLevel, defect: Cause.squash(cause) });
    });
    const runtime = await run(
      Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }).pipe(
        Effect.provide(Logger.layer([logger]))
      )
    );
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ticker");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(died);
        }),
      }
    ) {}
    expect((await run(runtime.handle(Ticker).read)).result).toBe("ticker");
    expect(await logged.promise).toEqual({ level: "Error", defect: died });
    await run(runtime.stop);
  });

  test("annotates a defect no call answers with the runtime, node and incarnation", async () => {
    const lines: Array<Readonly<Record<string, unknown>>> = [];
    const second = Promise.withResolvers<void>();
    const logger = Logger.make(({ fiber }) => {
      lines.push(fiber.getRef(References.CurrentLogAnnotations));
      if (lines.length === 2) {
        second.resolve();
      }
    });
    const runtime = await run(
      Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }).pipe(
        Effect.provide(Logger.layer([logger]))
      )
    );
    class Clock extends Frond.Node(
      {
        name: "Clock",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("clock");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ticker");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(new Error("socket closed"));
        }),
      }
    ) {}
    expect((await run(runtime.handle(Clock).read)).result).toBe("clock");
    expect((await run(runtime.handle(Ticker).read)).result).toBe("ticker");
    await run(runtime.handle(Ticker).evict);
    expect((await run(runtime.handle(Ticker).read)).result).toBe("ticker");
    await second.promise;
    const at = (incarnation: number) => ({
      "frond.runtime.id": runtime.id,
      "frond.node": "Ticker",
      "frond.incarnation": incarnation,
    });
    // An incarnation is numbered by the job that acquired it: Clock's took the first, Ticker's the
    // second, and the second defect is the next incarnation's, acquired by the read after the
    // evict.
    expect(lines).toEqual([at(2), at(4)]);
    await run(runtime.stop);
  });
  test("runs an operation body on the caller's scheduler, which lets the host take turns", async () => {
    const { runtime, scheduler } = await run(
      Effect.gen(function* () {
        const scheduler = yield* Scheduler.Scheduler;
        const runtime = yield* Frond.Runtime.start({
          realm: Realm.make(),
          closeTimeout: "5 seconds",
        });
        return { runtime, scheduler };
      })
    );
    // A workload that yields many times: on the caller's scheduler, the host's own task runs
    // between its turns.
    const workload = Effect.gen(function* () {
      const running = yield* Scheduler.Scheduler;
      let hostTurn = false;
      setImmediate(() => {
        hostTurn = true;
      });
      for (let turn = 0; turn < 250; turn += 1) {
        yield* Effect.yieldNow;
      }
      return { mode: running.executionMode, same: running === scheduler, hostTurn };
    });
    class Chart extends Frond.Node(
      { name: "Chart", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "5 seconds" }
        ),
        operations: {
          draw: Frond.Operation(
            function* () {
              return yield* workload;
            },
            { timeout: "5 seconds", admission: "queue" }
          ),
        },
      }
    ) {}
    try {
      const chart = runtime.handle(Chart);
      await run(chart.read);
      const direct = await run(workload);
      expect(direct.same).toBe(true);
      expect(await run(chart.operations.draw())).toEqual(direct);
    } finally {
      await run(runtime.stop);
    }
  });
});

// Type contracts: each refusal sits beside the body that compiles.
class Database extends Context.Service<Database, { readonly query: Effect.Effect<number> }>()(
  "Database"
) {}
const Region = Context.Reference("Region", { defaultValue: () => "eu" });

export const contracts = (): unknown => {
  class Scoped extends Frond.Node(
    {
      name: "Scoped",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          yield* Effect.addFinalizer(() => Effect.void);
          const region = yield* Region;
          return region;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const scopedValue: Effect.Effect<string, Frond.ReadError> = Effect.flatMap(
    Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }),
    (runtime) => Effect.map(runtime.handle(Scoped).read, (node) => node.result)
  );

  class Failing extends Frond.Node(
    {
      name: "Failing",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<never>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.fail("no desk" as const);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const failing: Frond.NodeClass<never, "no desk" | Frond.NodeConstructionFailed> = Failing;

  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly [string, unknown]>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const shopId: string = ctx.key.shopId;
          // @ts-expect-error a key holds only its declared fields
          const region = ctx.key.region;
          return yield* Effect.succeed([shopId, region] as const);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const keyed = (runtime: Frond.Runtime) => {
    const orders = runtime.handle(Orders, { shopId: "a" });
    // @ts-expect-error a keyed node takes its key
    const unkeyed = runtime.handle(Orders);
    // @ts-expect-error the key has the declared type
    const mistyped = runtime.handle(Orders, { shopId: 1 });
    // @ts-expect-error a node without a key takes none
    const extra = runtime.handle(Failing, { shopId: "a" });
    // @ts-expect-error `Key.none` names no key outside a hook's arguments
    const none = runtime.handle(Failing, Frond.Key.none);
    // @ts-expect-error a keyed node takes its key, never `Key.none`
    const noneForKey = runtime.handle(Orders, Frond.Key.none);
    return [orders, unkeyed, mistyped, extra, none, noneForKey];
  };
  Frond.Node(
    {
      name: "DateKey",
      // @ts-expect-error a key holds only plain data
      key: Frond.Key.structure<{ readonly day: Date }>(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // An array element may be undefined, as a field may.
  Frond.Key.structure<{ readonly range: ReadonlyArray<number | undefined> }>();
  // @ts-expect-error `object` may hold a Date or a Map
  Frond.Key.structure<{ readonly filter: object }>();
  // `{}` and `any`, spelled as a consumer's code may reach them: `{}` is `unknown` without
  // `null` and `undefined`, and `JSON.parse` answers `any`.
  type Filled = NonNullable<unknown>;
  type Parsed = ReturnType<typeof JSON.parse>;
  // @ts-expect-error `{}` may hold any value but null and undefined
  Frond.Key.structure<{ readonly filter: Filled }>();
  // @ts-expect-error `any` may hold anything
  Frond.Key.structure<{ readonly filter: Parsed }>();
  // @ts-expect-error `any` may hold anything, at the top as in a field
  Frond.Key.structure<Parsed>();
  // @ts-expect-error a field keyed by a symbol is not plain data, as `handle` refuses it
  Frond.Key.structure<{ readonly [symbolKey]: string }>();
  // @ts-expect-error a symbol-keyed field is refused however deep it sits
  Frond.Key.structure<{ readonly shop: { readonly id: string; readonly [symbolKey]: string } }>();
  // An array's own symbol-keyed members, such as its iterator, are not fields.
  Frond.Key.structure<{ readonly ids: ReadonlyArray<string> }>();
  // Every field of a key names the instance: a key takes no projection.
  // @ts-expect-error a structure key declares no projection
  Frond.Key.structure<{ readonly id: string; readonly locale: string }>((key) => ({ id: key.id }));
  Frond.Node(
    // @ts-expect-error every node declares its key
    {
      name: "Keyless",
      result: Frond.Result.type<unknown>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "NoKey",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          // @ts-expect-error a node without a key reads no key fields
          const field = ctx.key.id;
          return yield* Effect.succeed(field);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "KeyFromDependencies",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error only `key` declares a key type, not the `dependencies` parameter
      dependencies: Frond.Dependencies((_key: { readonly id: string }) => ({})),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );

  Frond.Node(
    {
      name: "NeedsService",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        // @ts-expect-error a requirement other than Scope or a reference is refused
        // @effect-diagnostics-next-line missingEffectContext:off
        function* () {
          const database = yield* Database;
          return yield* database.query;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "Effect",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      // @ts-expect-error a body that returns an Effect is refused
      acquire: () => Effect.succeed(1),
    }
  );
  Frond.Node(
    {
      name: "Value",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      // @ts-expect-error a body that returns a value is refused
      acquire: () => 1,
    }
  );
  Frond.Node(
    {
      name: "Async",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      // @ts-expect-error an async function is refused
      acquire: async () => 1,
    }
  );
  Frond.Node(
    {
      name: "AsyncGenerator",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      acquire: Frond.Acquire(
        // @ts-expect-error an async generator is refused
        async function* () {
          yield* Effect.succeed(1);
          return 1;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  return [scopedValue, failing, keyed];
};

describe("a runtime started with replace", () => {
  class Catalog extends Frond.Node(
    {
      name: "Catalog",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed("online");
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}

  class OfflineCatalog extends Frond.Node(
    {
      name: "OfflineCatalog",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed("offline");
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}

  test("its replacement carries a symbol an app's production bundle can show", () => {
    const replacement = Frond.Runtime.replace(Catalog, OfflineCatalog);
    expect(Object.getOwnPropertySymbols(replacement).map((symbol) => symbol.description)).toEqual([
      "frond/replacement",
    ]);
  });

  const readCatalog = (replace?: Frond.RuntimeOptions["replace"]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const realm = yield* Realm.scoped();
        const runtime = yield* Frond.Runtime.start({
          realm,
          closeTimeout: "5 seconds",
          ...(replace === undefined ? {} : { replace }),
        });
        yield* Effect.addFinalizer(() => runtime.stop);
        return (yield* runtime.handle(Catalog).read).result;
      })
    );

  test("without it, the original node runs", async () => {
    expect(await run(readCatalog())).toBe("online");
  });

  test("the testing entry's replace is the main entry's", () => {
    expect(Testing.replace).toBe(Frond.Runtime.replace);
  });

  test("the fake runs under the original class's handle", async () => {
    expect(await run(readCatalog([Frond.Runtime.replace(Catalog, OfflineCatalog)]))).toBe(
      "offline"
    );
  });

  test("a node replaced twice dies with a TypeError", async () => {
    const replacement = Frond.Runtime.replace(Catalog, OfflineCatalog);
    const exit = await Effect.runPromiseExit(readCatalog([replacement, replacement]));
    const died = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(died).toBeInstanceOf(TypeError);
    expect((died as TypeError).message).toBe("frond: node Catalog is replaced more than once");
  });
});

describe("await using", () => {
  test("a runtime started with Frond.Runtime.start stops when its scope ends, and its closes run", async () => {
    const realm = Realm.make();
    const closed = Deferred.makeUnsafe<void>();
    class Desk extends Frond.Node(
      { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* released(closed);
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let kept: Frond.Runtime | undefined;
    {
      await using runtime = await Effect.runPromise(
        Frond.Runtime.start({ realm, closeTimeout: "5 seconds" })
      );
      kept = runtime;
      expect((await Effect.runPromise(runtime.handle(Desk).read)).result).toBe(1);
    }
    expect(Deferred.isDoneUnsafe(closed)).toBe(true);
    const after = await Effect.runPromise(Effect.exit(kept.handle(Desk).read));
    expect(Exit.isFailure(after)).toBe(true);
  });
});
