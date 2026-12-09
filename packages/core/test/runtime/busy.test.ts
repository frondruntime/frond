import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing, type TestRuntime } from "../../src/testing";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/** A node whose acquire and each body wait on the next gate in `gates`, if any. */
const ledgerOf = (gates: Array<Deferred.Deferred<void>>) => {
  const hold = Effect.suspend(() => {
    const gate = gates.shift();
    return gate === undefined ? Effect.void : Deferred.await(gate);
  });
  return class Ledger extends Frond.Node(
    {
      name: "Ledger",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ lines: Box<number> }>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          yield* hold;
          if (ctx.params.page < 0) {
            return yield* Effect.fail("no ledger" as const);
          }
          return { lines: Box.make(ctx.realm, 0) };
        },
        { timeout: "unbounded" }
      ),
      operations: {
        post: Frond.Operation(
          function* () {
            yield* hold;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* (ctx) {
          yield* hold;
          if (ctx.params.page < 0) {
            return yield* Effect.fail("no page" as const);
          }
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};
};

describe("busy", () => {
  test("is true through an acquire, from a call's admission to its settle, and through a refresh", async () => {
    const { realm, runtime, failures } = host();
    const [acquiring, first, second, refreshing] = [open(), open(), open(), open()] as const;
    const ledger = runtime.handle(ledgerOf([acquiring, first, second, refreshing]));
    const busy = () => peek(realm, ledger.busy);
    expect(busy()).toBe(false);

    const reading = Effect.runFork(ledger.read);
    await run(turns);
    expect(busy()).toBe(true);
    release(acquiring);
    await run(Fiber.join(reading));
    expect(busy()).toBe(false);

    const posting = Effect.runFork(ledger.operations.post());
    const queued = Effect.runFork(ledger.operations.post());
    await run(turns);
    expect(busy()).toBe(true);
    release(first);
    await run(Fiber.join(posting));
    // The queued call was admitted and has not settled.
    expect(busy()).toBe(true);
    release(second);
    await run(Fiber.join(queued));
    expect(busy()).toBe(false);

    const refreshed = Effect.runFork(ledger.refresh({ page: 2 }));
    await run(turns);
    expect(busy()).toBe(true);
    release(refreshing);
    await run(Fiber.join(refreshed));
    expect(busy()).toBe(false);

    await run(runtime.stop);
    expect(busy()).toBe(false);
    expect(failures).toEqual([]);
  });

  test("is false on a node whose acquire failed", async () => {
    const { realm, runtime, failures } = host();
    const ledger = runtime.handle(ledgerOf([]));
    expect(await run(Effect.exit(ledger.refresh({ page: -1 })))).toEqual(
      Exit.fail({ _tag: "Failed", failure: "no ledger" })
    );
    expect(peek(realm, ledger.busy)).toBe(false);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("landedAt", () => {
  const clocked = <A, E>(body: (runtime: TestRuntime) => Effect.Effect<A, E>): Promise<A> =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const runtime = yield* Testing.start();
          const exit = yield* Effect.exit(body(runtime));
          yield* runtime.stop;
          return yield* exit;
        }),
        TestClock.layer()
      )
    );

  test("reads the runtime's clock when an acquire lands, and moves on each refresh that lands", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const ledger = runtime.handle(ledgerOf([]));
        const landedAt = () => peek(runtime.realm, ledger.landedAt);
        expect(landedAt()).toBeUndefined();
        yield* TestClock.adjust("5 seconds");
        yield* ledger.read;
        expect(landedAt()).toBe(5000);

        yield* TestClock.adjust("2 seconds");
        yield* ledger.refresh({ page: 2 });
        expect(landedAt()).toBe(7000);

        // A refresh that fails, and an operation, land nothing.
        yield* TestClock.adjust("1 second");
        yield* Effect.exit(ledger.refresh({ page: -1 }));
        yield* ledger.operations.post();
        expect(landedAt()).toBe(7000);

        yield* ledger.refresh({ page: 3 });
        expect(landedAt()).toBe(8000);
        // Two landings in one millisecond still move it: each is later than the one before.
        yield* ledger.refresh({ page: 4 });
        expect(landedAt()).toBe(8001);

        // A node with no value has landed nothing.
        yield* ledger.evict;
        expect(landedAt()).toBeUndefined();
        yield* ledger.read;
        expect(landedAt()).toBe(8002);
      })
    ));
});

// Type contracts: each refusal sits beside the code that compiles.
export const contracts = (runtime: Frond.Runtime) => {
  const ledger = runtime.handle(ledgerOf([]));
  const busy: Computed<boolean> = ledger.busy;
  const landedAt: Computed<number | undefined> = ledger.landedAt;
  return [busy, landedAt] as const;
};
