import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm, Source, type UpdateRecord } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing, type TestRuntime } from "../../src/testing";
import { readyResult } from "../readyResult";
import { turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/** Runs a test body on a test runtime under the test clock, and stops the runtime after it. */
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

const current = { _tag: "Current" } as const;
const staleAt = (at: number) => ({ _tag: "Stale", staleAt: at }) as const;

/**
 * A node whose acquire answers 0 and whose refresh counts up, under `resultValidity`; its refresh
 * fails while `failing` is set.
 */
const counterOf = (resultValidity: Exclude<Frond.ResultValidity, { policy: "static" }>) => {
  const log: {
    refreshes: number;
    failing: boolean;
    interrupting: boolean;
    gate?: Deferred.Deferred<void>;
  } = {
    refreshes: 0,
    failing: false,
    interrupting: false,
  };
  class Counter extends Frond.Node(
    {
      name: "Counter",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ fetched: number }>(),
      resultValidity,
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ fetched: 0 });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        mutate: Frond.Operation(
          function* (ctx) {
            yield* ctx.validity.invalidate;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
        // Writes the fresh value the server answered, as a body does when it has the new shape.
        save: Frond.Operation(
          function* (ctx, then: "succeed" | "fail" | "invalidate" | "wait") {
            ctx.result.fetched = -1;
            yield* ctx.validity.confirm;
            if (then === "fail") {
              return yield* Effect.fail("save failed" as const);
            }
            if (then === "invalidate") {
              yield* ctx.validity.invalidate;
            } else if (then === "wait" && log.gate !== undefined) {
              yield* Deferred.await(log.gate);
            }
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* (ctx) {
          log.refreshes += 1;
          if (log.failing) {
            return yield* Effect.fail("refresh failed" as const);
          }
          if (log.interrupting) {
            if (log.gate !== undefined) {
              yield* Deferred.await(log.gate);
            }
            return yield* Effect.interrupt;
          }
          ctx.result.fetched = log.refreshes;
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  return { Counter, log };
};

describe("a refresh body's validity", () => {
  const feedOf = ({
    entered = Effect.void,
    resume = Effect.void,
    inspect,
    resultValidity = { policy: "manual" },
  }: {
    entered?: Effect.Effect<void>;
    resume?: Effect.Effect<void>;
    inspect?: (state: Computed<Frond.ValidityState>, context: object) => void;
    resultValidity?: Exclude<Frond.ResultValidity, { policy: "static" }>;
  } = {}) => {
    const seen: Array<Frond.ValidityState> = [];
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        resultValidity,
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            const state: Computed<Frond.ValidityState> = ctx.validity.state;
            seen.push(Source.peek(state));
            // @ts-expect-error a refresh cannot invalidate its value
            expect(ctx.validity.invalidate).toBeUndefined();
            // @ts-expect-error a refresh cannot confirm its value
            expect(ctx.validity.confirm).toBeUndefined();
            yield* entered;
            yield* resume;
            inspect?.(state, ctx);
            seen.push(Source.peek(state));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    return { Feed, seen };
  };

  test("reads Current on a normal refresh", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Feed, seen } = feedOf();
        const feed = runtime.handle(Feed);
        yield* feed.read;
        yield* feed.refresh();
        expect(seen).toEqual([current, current]);
      })
    ));

  test("shares the validity getter across refreshes", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const getters: Array<PropertyDescriptor["get"]> = [];
        const { Feed } = feedOf({
          inspect: (_state, context) => {
            const descriptor =
              Object.getOwnPropertyDescriptor(context, "validity") ??
              Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), "validity");
            getters.push(descriptor?.get);
          },
        });
        const feed = runtime.handle(Feed);
        yield* feed.read;
        yield* feed.refresh();
        yield* feed.refresh();
        expect(getters).toHaveLength(2);
        expect(typeof getters[0]).toBe("function");
        expect(getters[1]).toBe(getters[0]);
      })
    ));

  test("sees time-bound expiry only after a read notices it", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Feed, seen } = feedOf({
          resultValidity: { policy: "timeBound", staleAfter: "1 minute" },
        });
        const feed = runtime.handle(Feed);
        yield* feed.read;
        yield* TestClock.adjust("1 minute");
        yield* feed.refresh();
        expect(seen).toEqual([current, current]);

        yield* TestClock.adjust("1 minute");
        yield* feed.read;
        yield* turns;
        expect(seen).toEqual([current, current, staleAt(120_000), staleAt(120_000)]);
      })
    ));

  test("reads Stale when invalidated before the refresh", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Feed, seen } = feedOf();
        const feed = runtime.handle(Feed);
        yield* feed.read;
        yield* feed.validity.invalidate;
        yield* feed.refresh();
        expect(seen).toEqual([staleAt(0), staleAt(0)]);
      })
    ));

  test("reads an invalidate that happens during the refresh", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const { Feed, seen } = feedOf({
          entered: Effect.asVoid(Deferred.succeed(entered, undefined)),
          resume: Deferred.await(resume),
        });
        const feed = runtime.handle(Feed);
        yield* feed.read;
        const refreshing = yield* Effect.forkChild(feed.refresh());
        yield* Effect.raceFirst(Deferred.await(entered), Fiber.join(refreshing));
        yield* feed.validity.invalidate;
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(refreshing);
        expect(seen).toEqual([current, staleAt(0)]);
      })
    ));

  test("rejects a write through the refresh body's validity observable", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Feed, seen } = feedOf({
          inspect: (state) => {
            expect(() =>
              Realm.update(runtime.realm, (_read, write) =>
                write(state as Box<Frond.ValidityState>, current)
              )
            ).toThrow();
            expect(Reflect.set(Source.peek(state), "staleAt", 42)).toBe(false);
          },
        });
        const feed = runtime.handle(Feed);
        yield* feed.read;
        yield* feed.validity.invalidate;
        yield* feed.refresh();
        expect(seen).toEqual([staleAt(0), staleAt(0)]);
      })
    ));

  test("reverting the invalidate's update record cannot change a refresh body's validity", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const records: Array<UpdateRecord> = [];
        const { Feed, seen } = feedOf({
          entered: Effect.asVoid(Deferred.succeed(entered, undefined)),
          resume: Deferred.await(resume),
          inspect: () => {
            expect(records).toHaveLength(1);
            for (const record of records) {
              Realm.update(runtime.realm, (_read, write) => write.revert(record));
            }
          },
        });
        const feed = runtime.handle(Feed);
        yield* feed.read;
        const refreshing = yield* Effect.forkChild(feed.refresh());
        yield* Effect.raceFirst(Deferred.await(entered), Fiber.join(refreshing));
        const remove = Realm.onUpdate(runtime.realm, (record) => records.push(record));
        try {
          yield* feed.validity.invalidate;
        } finally {
          remove();
        }
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(refreshing);
        expect(seen).toEqual([current, staleAt(0)]);
      })
    ));
});

describe("a static node", () => {
  class Plain extends Frond.Node(
    {
      name: "Plain",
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
    }
  ) {}

  test("is Current, and offers no invalidate", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const plain = runtime.handle(Plain);
        expect(readyResult(peek(runtime.realm, plain.validity.state))).toEqual(current);
        yield* plain.read;
        expect(readyResult(peek(runtime.realm, plain.validity.state))).toEqual(current);
        // @ts-expect-error a static node's handle has no invalidate
        expect(plain.validity.invalidate).toBeUndefined();
      })
    ));

  test("offers no invalidate through a node class whose policy is not known", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        // A helper over any node with a number result may be handed a static one.
        const markOf = (node: Frond.NodeClass<number, Frond.NodeConstructionFailed>) =>
          // @ts-expect-error only a node known not to be static offers invalidate
          runtime.handle(node).validity.invalidate;
        expect(markOf(Plain)).toBeUndefined();
        yield* Effect.void;
      })
    ));
});

describe("a manual node", () => {
  test("marked stale while nobody watches it refreshes once, at its next read", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* TestClock.adjust("3 seconds");
        yield* counter.validity.invalidate;
        yield* turns;
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(staleAt(3000));
        expect(log.refreshes).toBe(0);
        expect(runtime.inspect().map((entry) => entry.validity)).toEqual([staleAt(3000)]);

        // The read answers the value held, without waiting, and starts one refresh.
        const value = (yield* counter.read).result;
        expect(value.fetched).toBe(0);
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        expect(peek(runtime.realm, counter.landedAt)).toBe(3000);
        expect((yield* counter.read).result.fetched).toBe(1);
        yield* turns;
        expect(log.refreshes).toBe(1);
      })
    ));

  test("marked stale while watched refreshes at once", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        yield* counter.validity.invalidate;
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        unwatch();
      })
    ));

  /** A manual node whose first refresh waits on `gate`. */
  const gatedOf = (gate: Deferred.Deferred<void>) => {
    const log = { refreshes: 0 };
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ fetched: number }>(),
        resultValidity: { policy: "manual" },
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ fetched: 0 });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            log.refreshes += 1;
            const seen = log.refreshes;
            if (seen === 1) {
              yield* Deferred.await(gate);
            }
            ctx.result.fetched = seen;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    return { Counter, log };
  };

  test("marked stale while watched during a refresh already running, refreshes again after it", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const { Counter, log } = gatedOf(gate);
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        yield* Effect.forkChild(counter.refresh());
        yield* turns;
        // The data changed after the running refresh fetched.
        yield* counter.validity.invalidate;
        yield* Deferred.succeed(gate, undefined);
        yield* turns;
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        unwatch();
      })
    ));

  test("marked stale while watched during a refresh already running, starts exactly one more", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const { Counter, log } = gatedOf(gate);
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        yield* Effect.forkChild(counter.refresh());
        yield* turns;
        yield* counter.validity.invalidate;
        yield* turns;
        // The running refresh fetched before the mark: nothing more starts while it runs.
        expect(log.refreshes).toBe(1);
        yield* Deferred.succeed(gate, undefined);
        yield* Testing.settle(runtime);
        expect({
          refreshes: log.refreshes,
          state: peek(runtime.realm, counter.validity.state)._tag,
        }).toEqual({ refreshes: 2, state: "Current" });
        unwatch();
      })
    ));

  test("a failed stale refresh of a watched value starts nothing more until the hold lifts", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        log.failing = true;
        yield* counter.validity.invalidate;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(1);
        expect(peek(runtime.realm, counter.refreshState)._tag).toBe("Failed");

        // Each job that leaves the value stale and held starts nothing: reads here.
        yield* counter.read;
        yield* counter.read;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");

        log.failing = false;
        yield* counter.validity.invalidate;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        unwatch();
      })
    ));

  test("a stale refresh of a watched value that interrupts itself holds, as a failed one does", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        log.interrupting = true;
        yield* counter.validity.invalidate;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(1);
        expect(peek(runtime.realm, counter.refreshState)._tag).toBe("Defect");
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");

        log.interrupting = false;
        yield* counter.validity.invalidate;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        unwatch();
      })
    ));

  // The caller leaves in the same turn as the body is let go on, so the body's settle reaches the
  // lane before the caller's leaving does: the refresh ended interrupted while its caller still
  // waited there, which the lane never ordered.
  test("a refresh that interrupts itself just as its only caller leaves holds, as a failed one does", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const { Counter, log } = counterOf({ policy: "manual" });
        log.gate = gate;
        log.interrupting = true;
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        const refreshing = yield* Effect.forkChild(counter.refresh(), { startImmediately: true });
        yield* turns;
        expect(log.refreshes).toBe(1);
        Deferred.doneUnsafe(gate, Exit.void);
        refreshing.interruptUnsafe();
        const answer = yield* Fiber.await(refreshing);
        expect(Exit.isFailure(answer) && Cause.hasInterruptsOnly(answer.cause)).toBe(true);
        yield* turns;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(1);
        expect(peek(runtime.realm, counter.refreshState)._tag).toBe("Defect");
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");

        log.interrupting = false;
        delete log.gate;
        yield* counter.validity.invalidate;
        yield* Testing.settle(runtime);
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        unwatch();
      })
    ));

  test("marked stale during a refresh already running, stays stale until the next read", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const { Counter, log } = gatedOf(gate);
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* Effect.forkChild(counter.refresh());
        yield* turns;
        yield* counter.validity.invalidate;
        yield* Deferred.succeed(gate, undefined);
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
      })
    ));

  test("marked stale before a refresh starts, while a call runs ahead of it, lands current", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        log.gate = yield* Deferred.make<void>();
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const saving = yield* Effect.forkChild(counter.operations.save("wait"));
        yield* turns;
        // The refresh queues behind the running save, and the mark comes before it starts.
        const refreshing = yield* Effect.forkChild(counter.refresh());
        yield* turns;
        yield* counter.validity.invalidate;
        yield* turns;
        expect(log.refreshes).toBe(0);
        yield* Deferred.succeed(log.gate, undefined);
        yield* Fiber.join(saving);
        yield* Fiber.join(refreshing);
        expect({
          refreshes: log.refreshes,
          state: peek(runtime.realm, counter.validity.state)._tag,
        }).toEqual({ refreshes: 1, state: "Current" });
      })
    ));

  test("marked stale after a refresh is ordered but before its body runs, stays stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const refreshing = yield* Effect.forkChild(counter.refresh());
        // One yield lets the refresh's caller post its call, and the mark's job queues behind the
        // job that starts the refresh, so it runs after the body is ordered and before it runs.
        yield* Effect.yieldNow;
        yield* counter.validity.invalidate;
        const atMark = log.refreshes;
        yield* Fiber.join(refreshing);
        // A refresh that started after the mark would land current, as one queued behind a call
        // does; this one was already ordered, so it lands the value stale.
        expect({
          atMark,
          refreshes: log.refreshes,
          state: peek(runtime.realm, counter.validity.state)._tag,
        }).toEqual({ atMark: 0, refreshes: 1, state: "Stale" });
      })
    ));

  test("marked stale while nobody watches, refreshes once a watcher arrives", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        yield* turns;
        expect(log.refreshes).toBe(0);
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(counter.state)._tag,
          () => undefined
        );
        yield* turns;
        expect(log.refreshes).toBe(1);
        unwatch();
      })
    ));

  test("a failed stale refresh holds until the next invalidate", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        log.failing = true;
        yield* counter.validity.invalidate;
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(peek(runtime.realm, counter.refreshState)._tag).toBe("Failed");
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");

        // Further reads answer the value held and start nothing.
        yield* counter.read;
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);

        log.failing = false;
        yield* counter.validity.invalidate;
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
      })
    ));

  test("a refresh the app calls makes it Current", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        yield* counter.refresh();
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
      })
    ));

  test("an operation marks its own node stale through ctx.validity", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.operations.mutate();
        yield* turns;
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);
      })
    ));

  test("an operation that marks its node current makes a stale value Current as it lands", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        yield* counter.operations.save("succeed");
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(0);
      })
    ));

  test("an operation that marks its node current and then fails leaves it stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        yield* Effect.exit(counter.operations.save("fail"));
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
      })
    ));

  test("an operation's staged writes and its confirm land in one update", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        class Price extends Frond.Node(
          {
            name: "Price",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<{ amount: Box<number> }>(),
            resultValidity: { policy: "manual" },
          },
          {
            acquire: Frond.Acquire(
              function* (ctx) {
                return yield* Effect.succeed({ amount: Box.make(ctx.realm, 1) });
              },
              { timeout: "unbounded" }
            ),
            operations: {
              set: Frond.Operation(
                function* (ctx, amount: number) {
                  ctx.update((_read, write) => {
                    write(ctx.result.amount, amount);
                  });
                  yield* ctx.validity.confirm;
                  if (amount < 0) {
                    return yield* Effect.fail("negative" as const);
                  }
                },
                { timeout: "unbounded", admission: "queue" }
              ),
            },
            refresh: Frond.Refresh(
              function* () {
                yield* Effect.void;
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
        const price = runtime.handle(Price);
        const { amount } = (yield* price.read).result;
        yield* price.validity.invalidate;
        const seen: Array<string> = [];
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => `${read(amount)} ${read(price.validity.state)._tag}`,
          (both) => {
            seen.push(both);
          }
        );
        yield* Effect.exit(price.operations.set(-1));
        expect(peek(runtime.realm, amount)).toBe(1);
        expect(readyResult(peek(runtime.realm, price.validity.state))._tag).toBe("Stale");
        yield* price.operations.set(2);
        expect(seen).toEqual(["2 Current"]);
        unwatch();
      })
    ));

  test("an operation's later invalidate undoes its confirm", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.operations.save("invalidate");
        yield* turns;
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
      })
    ));

  test("a mark from elsewhere after an operation marked its node current keeps it stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const gate = yield* Deferred.make<void>();
        log.gate = gate;
        const saving = yield* Effect.forkChild(counter.operations.save("wait"));
        yield* turns;
        yield* counter.validity.invalidate;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(saving);
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
      })
    ));

  test("a dependent's operation marks its dependency stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        class Basket extends Frond.Node(
          {
            name: "Basket",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<string>(),
            dependencies: Frond.Dependencies(() => ({ counter: Frond.Dependency.on(Counter) })),
          },
          {
            acquire: Frond.Acquire(
              function* () {
                return yield* Effect.succeed("basket");
              },
              { timeout: "unbounded" }
            ),
            operations: {
              checkout: Frond.Operation(
                function* (ctx) {
                  yield* ctx.dependencies.counter.validity.invalidate;
                },
                { timeout: "unbounded", admission: "queue" }
              ),
            },
          }
        ) {}
        const basket = runtime.handle(Basket);
        const counter = runtime.handle(Counter);
        yield* basket.read;
        yield* basket.operations.checkout();
        yield* turns;
        expect(readyResult(peek(runtime.realm, counter.validity.state))._tag).toBe("Stale");
        // A dependent's acquire is a read too.
        yield* basket.evict;
        yield* basket.read;
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
      })
    ));

  test("an evicted node's next incarnation starts Current", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        yield* counter.evict;
        yield* turns;
        yield* counter.read;
        yield* turns;
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        expect(log.refreshes).toBe(0);
      })
    ));
});

describe("a time-bound node", () => {
  test("turns stale at a read once staleAfter has passed since it landed", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "timeBound", staleAfter: "1 minute" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* TestClock.adjust("59 seconds");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(0);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);

        yield* TestClock.adjust("1 second");
        // No timer: nothing changes until a read notices.
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        expect((yield* counter.read).result.fetched).toBe(0);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(staleAt(60_000));
        yield* turns;
        expect(log.refreshes).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        expect(peek(runtime.realm, counter.landedAt)).toBe(60_000);
      })
    ));

  test("an operation that marks it current restarts staleAfter from then", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "timeBound", staleAfter: "1 minute" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* TestClock.adjust("50 seconds");
        yield* counter.operations.save("succeed");
        yield* TestClock.adjust("30 seconds");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(0);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
        yield* TestClock.adjust("30 seconds");
        yield* counter.read;
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(staleAt(110_000));
        yield* turns;
        expect(log.refreshes).toBe(1);
      })
    ));

  test("a failed stale refresh holds for staleAfter from its failure", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "timeBound", staleAfter: "1 minute" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        log.failing = true;
        yield* TestClock.adjust("1 minute");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);

        yield* TestClock.adjust("59 seconds");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(1);

        log.failing = false;
        yield* TestClock.adjust("1 second");
        yield* counter.read;
        yield* turns;
        expect(log.refreshes).toBe(2);
        expect(readyResult(peek(runtime.realm, counter.validity.state))).toEqual(current);
      })
    ));
});

describe("declaring a policy", () => {
  test("a manual or time-bound node without a refresh is refused", () => {
    expect(
      () =>
        class Bare extends Frond.Node(
          {
            name: "Bare",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<unknown>(),
            resultValidity: { policy: "manual" },
          },
          // @ts-expect-error a manual node declares a refresh
          {
            acquire: Frond.Acquire(
              function* () {
                return yield* Effect.succeed(1);
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
    ).toThrow(TypeError);
  });

  test("a time-bound node with a staleAfter that is not a positive finite duration is refused", () => {
    expect(
      () =>
        class Never extends Frond.Node(
          {
            name: "Never",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<{ fetched: number }>(),
            resultValidity: { policy: "timeBound", staleAfter: "0 millis" },
          },
          {
            acquire: Frond.Acquire(
              function* () {
                return yield* Effect.succeed({ fetched: 0 });
              },
              { timeout: "unbounded" }
            ),
            refresh: Frond.Refresh(
              function* () {
                yield* Effect.void;
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
    ).toThrow(RangeError);
  });
});

// A quote at price 1, marked stale, whose `replace` stages the price and marks it current, then
// waits; replacing with 3 fails.
const quoteFixture = async () => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  let writes = 0;
  class Quote extends Frond.Node(
    {
      name: "Quote",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ price: Box<number> }>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ price: Box.make(ctx.realm, 1) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        replace: Frond.Operation(
          function* (ctx, price: number) {
            if (price === 3) {
              return yield* Effect.fail("offline" as const);
            }
            writes += 1;
            ctx.update((_read, write) => {
              write(ctx.result.price, price);
            });
            yield* ctx.validity.confirm;
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          },
          { admission: "latest", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const runtime = await Effect.runPromise(Testing.start());
  const quote = runtime.handle(Quote);
  const value = (await Effect.runPromise(quote.read)).result;
  await Effect.runPromise(quote.validity.invalidate);
  const snapshot = () =>
    Realm.untracked(runtime.realm, (read) => [read(value.price), read(quote.validity.state)._tag]);
  return { runtime, quote, entered, release, snapshot, writes: () => writes };
};

describe("a call that lost its right to commit", () => {
  test("whose only caller left lands neither its write nor its freshness", async () => {
    const { runtime, quote, entered, release, snapshot } = await quoteFixture();
    const controller = new AbortController();
    const call = Frond.runEffect(quote.operations.replace(2), { signal: controller.signal });
    await Effect.runPromise(Deferred.await(entered));
    controller.abort();
    Effect.runSync(Deferred.succeed(release, undefined));
    expect(await call).toMatchObject({ _tag: "Interrupted", reason: "Aborted" });
    await Effect.runPromise(runtime.awaitEvent((event) => event._tag === "CallEnded"));
    await Frond.runEffect(quote.operations.replace(3));

    expect(snapshot()).toEqual([1, "Stale"]);
    await Effect.runPromise(runtime.stop);
  });

  test("that a newer call superseded cannot mark the old value current", async () => {
    const { runtime, quote, entered, release, snapshot } = await quoteFixture();
    const first = Frond.runEffect(quote.operations.replace(2));
    await Effect.runPromise(Deferred.await(entered));
    const second = Frond.runEffect(quote.operations.replace(3));
    Effect.runSync(Deferred.succeed(release, undefined));
    expect(await first).toMatchObject({ _tag: "Interrupted", reason: "Superseded" });
    expect(await second).toMatchObject({ _tag: "Failure" });

    expect(snapshot()).toEqual([1, "Stale"]);
    await Effect.runPromise(runtime.stop);
  });

  test("keeps it while a joiner still waits, and its body runs once", async () => {
    const { runtime, quote, entered, release, snapshot, writes } = await quoteFixture();
    const controller = new AbortController();
    const first = Frond.runEffect(quote.operations.replace(2), { signal: controller.signal });
    await Effect.runPromise(Deferred.await(entered));
    const second = Frond.runEffect(quote.operations.replace(2));
    controller.abort();
    Effect.runSync(Deferred.succeed(release, undefined));
    expect(await first).toMatchObject({ _tag: "Interrupted", reason: "Aborted" });
    expect(await second).toMatchObject({ _tag: "Success" });

    expect(writes()).toBe(1);
    expect(snapshot()).toEqual([2, "Current"]);
    await Effect.runPromise(runtime.stop);
  });
});

describe("a refresh whose only caller left", () => {
  const feedFixture = async (fails: boolean) => {
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    let refreshes = 0;
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ items: Box<number> }>(),
        resultValidity: { policy: "manual" },
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ items: Box.make(ctx.realm, 0) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            refreshes += 1;
            if (refreshes === 1) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
            }
            if (fails) {
              return yield* Effect.fail("offline" as const);
            }
            ctx.update((_read, write) => {
              write(ctx.result.items, refreshes);
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const runtime = await Effect.runPromise(Testing.start());
    const feed = runtime.handle(Feed);
    const value = (await Effect.runPromise(feed.read)).result;
    await Effect.runPromise(feed.validity.invalidate);
    const controller = new AbortController();
    const call = Frond.runEffect(feed.refresh(), { signal: controller.signal });
    await Effect.runPromise(Deferred.await(entered));
    return { runtime, feed, value, controller, release, call, refreshes: () => refreshes };
  };

  test("still lands for the reads that found the value stale while it ran", async () => {
    const { runtime, feed, value, controller, release, call } = await feedFixture(false);
    await Effect.runPromise(feed.read);
    controller.abort();
    Effect.runSync(Deferred.succeed(release, undefined));
    await call;
    await Effect.runPromise(Effect.sleep("20 millis"));

    const seen = Realm.untracked(runtime.realm, (read) => [
      read(value.items),
      read(feed.validity.state)._tag,
    ]);
    expect(seen).toEqual([1, "Current"]);
    await Effect.runPromise(runtime.stop);
  });

  test("and failed holds, so the next read fetches nothing", async () => {
    const { runtime, feed, controller, release, call, refreshes } = await feedFixture(true);
    controller.abort();
    Effect.runSync(Deferred.succeed(release, undefined));
    await call;
    await Effect.runPromise(Effect.sleep("20 millis"));
    await Effect.runPromise(feed.read);
    await Effect.runPromise(Effect.sleep("20 millis"));

    expect(refreshes()).toBe(1);
    await Effect.runPromise(runtime.stop);
  });
});

describe("a time-bound value's staleAfter", () => {
  test("counts from the clock, however many landings share one millisecond", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        class Rate extends Frond.Node(
          {
            name: "Rate",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<{ value: Box<number> }>(),
            resultValidity: { policy: "timeBound", staleAfter: 1000 },
          },
          {
            acquire: Frond.Acquire(
              function* (ctx) {
                return yield* Effect.succeed({ value: Box.make(ctx.realm, 0) });
              },
              { timeout: "unbounded" }
            ),
            refresh: Frond.Refresh(
              function* () {
                yield* Effect.void;
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
        const rate = runtime.handle(Rate);
        yield* rate.read;
        for (let landing = 0; landing < 100; landing += 1) {
          yield* rate.refresh();
        }
        // Each landing still moves `landedAt`, so its watchers see every one.
        expect(peek(runtime.realm, rate.landedAt)).toBe(100);
        yield* TestClock.adjust("1000 millis");
        yield* rate.read;
        yield* Effect.yieldNow;

        expect(readyResult(peek(runtime.realm, rate.validity.state))).toEqual(staleAt(1000));
      })
    ));
});

describe("each validity transition", () => {
  // The validity events collected so far, as the transition and what made it.
  const changes = (runtime: TestRuntime) =>
    runtime.collected.flatMap((event) =>
      event._tag === "ValidityChanged" ? [`${event.validity} by ${event.by}`] : []
    );

  test("is an event: invalidate, a refresh landing, and an operation's confirm", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* counter.validity.invalidate;
        // A second invalidate of a stale value moves nothing.
        yield* counter.validity.invalidate;
        yield* counter.read;
        yield* turns;
        yield* counter.validity.invalidate;
        yield* counter.operations.save("succeed");
        yield* turns;
        expect(changes(runtime)).toEqual([
          "Stale by invalidate",
          "Current by refresh",
          "Stale by invalidate",
          "Current by confirm",
        ]);
        const [event] = runtime.collected.filter((each) => each._tag === "ValidityChanged");
        expect(event).toMatchObject({ node: "Counter", keyText: "", incarnation: 1 });
      })
    ));

  test("the change an operation's word lands comes before its call's end, whether the call staged writes or not", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        class Cart extends Frond.Node(
          {
            name: "Cart",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<Box<number>>(),
            resultValidity: { policy: "manual" },
          },
          {
            acquire: Frond.Acquire(
              function* (ctx) {
                return yield* Effect.succeed(Box.make(ctx.realm, 0));
              },
              { timeout: "unbounded" }
            ),
            operations: {
              // Says its word, and with `write` also stages the value the server answered.
              save: Frond.Operation(
                function* (ctx, input: { word: "invalidate" | "confirm"; write: boolean }) {
                  if (input.write) {
                    ctx.update((_read, write) => write(ctx.result, 1));
                  }
                  yield* ctx.validity[input.word];
                },
                { timeout: "unbounded", admission: "queue" }
              ),
            },
            refresh: Frond.Refresh(
              function* () {
                yield* Effect.void;
              },
              { timeout: "unbounded" }
            ),
          }
        ) {}
        const cart = runtime.handle(Cart);
        yield* cart.read;
        yield* cart.operations.save({ word: "invalidate", write: false });
        yield* cart.operations.save({ word: "confirm", write: false });
        yield* cart.operations.save({ word: "invalidate", write: true });
        yield* cart.operations.save({ word: "confirm", write: true });
        yield* turns;
        expect(
          runtime.collected.flatMap((event) =>
            event._tag === "ValidityChanged"
              ? [`${event.validity} by ${event.by}`]
              : event._tag === "CallEnded"
                ? [`${event.call} ${event.end}`]
                : []
          )
        ).toEqual([
          "Stale by invalidate",
          "save Success",
          "Current by confirm",
          "save Success",
          "Stale by invalidate",
          "save Success",
          "Current by confirm",
          "save Success",
        ]);
      })
    ));

  test("is an event when staleAfter passes, noticed by a read, and an acquire lands none", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter } = counterOf({ policy: "timeBound", staleAfter: "1 minute" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        yield* TestClock.adjust("1 minute");
        yield* counter.read;
        yield* turns;
        expect(changes(runtime)).toEqual(["Stale by staleAfter", "Current by refresh"]);
      })
    ));

  test("is none for a confirm that an invalidate made during its call keeps stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Counter, log } = counterOf({ policy: "manual" });
        const counter = runtime.handle(Counter);
        yield* counter.read;
        log.gate = Deferred.makeUnsafe<void>();
        const saving = yield* Effect.forkChild(counter.operations.save("wait"), {
          startImmediately: true,
        });
        yield* turns;
        yield* counter.validity.invalidate;
        yield* Deferred.succeed(log.gate, undefined);
        yield* Fiber.join(saving);
        yield* turns;
        // The call confirmed before the invalidate, so the later mark keeps the value stale.
        expect(changes(runtime)).toEqual(["Stale by invalidate"]);
      })
    ));
});

// A cart at 0 under the manual policy, whose `save` stages a write of 1, says `words` in order
// through its own validity, then succeeds, fails, or waits on `gate` and succeeds. Its refresh
// counts its runs and notes whether the caller of the last `save` had been answered when it ran.
const cartOf = () => {
  const log = { refreshes: 0, answered: false, answeredAtRefresh: [] as Array<boolean> };
  const gate = Deferred.makeUnsafe<void>();
  class Cart extends Frond.Node(
    {
      name: "Cart",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<Box<number>>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          log.refreshes += 1;
          log.answeredAtRefresh.push(log.answered);
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (
            ctx,
            input: {
              readonly words: ReadonlyArray<"invalidate" | "confirm">;
              readonly ending: "succeed" | "fail" | "wait";
            }
          ) {
            ctx.update((_read, write) => write(ctx.result, 1));
            for (const word of input.words) {
              yield* ctx.validity[word];
            }
            if (input.ending === "fail") {
              return yield* Effect.fail("offline" as const);
            }
            if (input.ending === "wait") {
              yield* Deferred.await(gate);
            }
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  return { Cart, log, gate };
};

describe("an operation body's validity word", () => {
  test("a failed save drops its staged write and validity mark", async () => {
    const { Cart, log } = cartOf();
    await using runtime = await Effect.runPromise(Testing.start());
    const cart = runtime.handle(Cart);
    const node = await Effect.runPromise(cart.read);
    expect(
      await Frond.runEffect(cart.operations.save({ words: ["invalidate"], ending: "fail" }))
    ).toMatchObject({ _tag: "Failure", error: "offline" });
    const state = peek(runtime.realm, cart.validity.state)._tag;
    await Effect.runPromise(cart.read);
    await Effect.runPromise(Testing.settle(runtime));
    expect({ count: peek(runtime.realm, node.result), state, refreshes: log.refreshes }).toEqual({
      count: 0,
      state: "Current",
      refreshes: 0,
    });
  });

  test("an invalidate on a watched node lands with the call, then starts one refresh", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Cart, log, gate } = cartOf();
        const cart = runtime.handle(Cart);
        const node = yield* cart.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(cart.state)._tag,
          () => undefined
        );
        const seen: Array<string> = [];
        const unwatchBoth = Realm.watch(
          runtime.realm,
          (read) => `${read(node.result)} ${read(cart.validity.state)._tag}`,
          (both) => {
            seen.push(both);
          }
        );
        const saving = yield* Effect.forkChild(
          Effect.tap(cart.operations.save({ words: ["invalidate"], ending: "wait" }), () =>
            Effect.sync(() => {
              log.answered = true;
            })
          )
        );
        yield* turns;
        // The body said its word and still runs: nothing of the call shows yet.
        expect(peek(runtime.realm, cart.validity.state)._tag).toBe("Current");
        expect(log.refreshes).toBe(0);
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(saving);
        yield* turns;
        expect({ seen, refreshes: log.refreshes, answered: log.answeredAtRefresh }).toEqual({
          // The staged write and the mark show in one update; the refresh's landing follows.
          seen: ["1 Stale", "1 Current"],
          refreshes: 1,
          answered: [true],
        });
        unwatchBoth();
        unwatch();
      })
    ));

  test("an invalidate on a watched node whose refresh waits behind the call starts no second refresh", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Cart, log, gate } = cartOf();
        const cart = runtime.handle(Cart);
        yield* cart.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(cart.state)._tag,
          () => undefined
        );
        const saving = yield* Effect.forkChild(
          cart.operations.save({ words: ["invalidate"], ending: "wait" })
        );
        yield* turns;
        // Marked stale while the call runs: the watched value's refresh queues behind it.
        yield* cart.validity.invalidate;
        yield* turns;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(saving);
        yield* turns;
        // The queued refresh fetched after the call's mark, so it alone makes the value current.
        expect({
          refreshes: log.refreshes,
          state: peek(runtime.realm, cart.validity.state)._tag,
        }).toEqual({ refreshes: 1, state: "Current" });
        unwatch();
      })
    ));

  test("a watched value marked stale while a refresh waits behind a call refreshes once that refresh's caller leaves", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Cart, log, gate } = cartOf();
        const cart = runtime.handle(Cart);
        yield* cart.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(cart.state)._tag,
          () => undefined
        );
        const saving = yield* Effect.forkChild(cart.operations.save({ words: [], ending: "wait" }));
        yield* turns;
        // A screen pulls to refresh while the save runs: its refresh queues behind the call.
        const pulling = yield* Effect.forkChild(cart.refresh());
        yield* turns;
        yield* cart.validity.invalidate;
        yield* turns;
        // The screen unmounts: its refresh leaves before it began.
        yield* Fiber.interrupt(pulling);
        yield* turns;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(saving);
        yield* turns;
        expect({
          refreshes: log.refreshes,
          state: peek(runtime.realm, cart.validity.state)._tag,
        }).toEqual({ refreshes: 1, state: "Current" });
        unwatch();
      })
    ));

  test("the body's last word wins: invalidate then confirm lands Current", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Cart, log } = cartOf();
        const cart = runtime.handle(Cart);
        yield* cart.read;
        yield* cart.validity.invalidate;
        yield* cart.operations.save({ words: ["invalidate", "confirm"], ending: "succeed" });
        expect(peek(runtime.realm, cart.validity.state)._tag).toBe("Current");
        yield* cart.read;
        yield* turns;
        expect(log.refreshes).toBe(0);
      })
    ));

  test("the body's last word wins: confirm then invalidate lands Stale", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Cart } = cartOf();
        const cart = runtime.handle(Cart);
        yield* cart.read;
        yield* cart.operations.save({ words: ["confirm", "invalidate"], ending: "succeed" });
        expect(peek(runtime.realm, cart.validity.state)._tag).toBe("Stale");
      })
    ));

  test("an invalidate on a call its incarnation's close lets go past the close limit lands nothing", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const runtime = yield* Testing.start({ closeTimeout: "1 second" });
          const cancelled = Deferred.makeUnsafe<void>();
          const entered = Deferred.makeUnsafe<void>();
          class Draft extends Frond.Node(
            {
              name: "Draft",
              key: Frond.Key.singleton(),
              result: Frond.Result.type<{ text: Box<string> }>(),
              resultValidity: { policy: "manual" },
            },
            {
              acquire: Frond.Acquire(
                function* (ctx) {
                  return yield* Effect.succeed({ text: Box.make(ctx.realm, "") });
                },
                { timeout: "unbounded" }
              ),
              refresh: Frond.Refresh(
                function* () {
                  yield* Effect.void;
                },
                { timeout: "unbounded" }
              ),
              operations: {
                // A request whose cancel the server acknowledges only later.
                send: Frond.Operation(
                  function* (ctx) {
                    yield* ctx.validity.invalidate;
                    yield* Deferred.succeed(entered, undefined);
                    return yield* Effect.onInterrupt(Effect.never, () => Deferred.await(cancelled));
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
              },
            }
          ) {}
          const draft = runtime.handle(Draft);
          yield* draft.read;
          const sending = yield* Effect.forkChild(Effect.exit(draft.operations.send()));
          yield* Deferred.await(entered);
          yield* Effect.forkChild(draft.evict);
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* turns;
          yield* Fiber.join(sending);
          yield* Deferred.succeed(cancelled, undefined);
          yield* turns;
          const changes = runtime.collected.filter((event) => event._tag === "ValidityChanged");
          yield* draft.read;
          const state = peek(runtime.realm, draft.validity.state)._tag;
          // The close past its limit is reported as a defect, which this test's stop dies with.
          yield* Effect.exit(runtime.stop);
          expect({ changes, state }).toEqual({ changes: [], state: "Current" });
        }),
        TestClock.layer()
      )
    ));
});

/**
 * A ledger whose `post` writes 1 to its box and always marks the value stale, ending as its input
 * says; `slow` times out after a second. Its refresh counts.
 */
const ledgerOf = () => {
  const log = { refreshes: 0, seenAtRefresh: [] as Array<number> };
  const gate = Deferred.makeUnsafe<void>();
  class Ledger extends Frond.Node(
    {
      name: "Ledger",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<Box<number>>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          log.refreshes += 1;
          log.seenAtRefresh.push(Realm.untracked(ctx.realm, (read) => read(ctx.result)));
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        post: Frond.Operation(
          function* (ctx, ending: "succeed" | "confirm" | "fail" | "die" | "wait") {
            ctx.update((_read, write) => write(ctx.result, 1));
            if (ending === "confirm") {
              yield* ctx.validity.confirm;
            }
            if (ending === "fail") {
              return yield* Effect.fail("offline" as const);
            }
            if (ending === "die") {
              return yield* Effect.die("crashed");
            }
            if (ending === "wait") {
              yield* Deferred.await(gate);
            }
          },
          { timeout: "unbounded", admission: "queue", invalidates: "always" }
        ),
        rename: Frond.Operation(
          function* () {
            yield* Deferred.await(gate);
          },
          { timeout: "unbounded", admission: "reject", invalidates: "always" }
        ),
        slow: Frond.Operation(
          function* () {
            yield* Effect.never;
          },
          { timeout: "1 second", admission: "queue", invalidates: "always" }
        ),
      },
    }
  ) {}
  return { Ledger, log, gate };
};

describe('an operation declared invalidates: "always"', () => {
  for (const ending of ["succeed", "confirm", "fail", "die"] as const) {
    test(`marks the value stale when its body ends with ${ending}`, () =>
      clocked((runtime) =>
        Effect.gen(function* () {
          const { Ledger } = ledgerOf();
          const ledger = runtime.handle(Ledger);
          yield* ledger.read;
          yield* Effect.exit(ledger.operations.post(ending));
          expect(peek(runtime.realm, ledger.validity.state)._tag).toBe("Stale");
        })
      ));
  }

  test("marks the value stale when its body times out", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Ledger } = ledgerOf();
        const ledger = runtime.handle(Ledger);
        yield* ledger.read;
        const slow = yield* Effect.forkChild(Effect.exit(ledger.operations.slow()));
        yield* turns;
        yield* TestClock.adjust("1 second");
        const exit = yield* Fiber.join(slow);
        expect({
          timedOut: Exit.isFailure(exit),
          state: peek(runtime.realm, ledger.validity.state)._tag,
        }).toEqual({ timedOut: true, state: "Stale" });
      })
    ));

  test("marks the value stale when its only caller leaves, and drops the staged write", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Ledger } = ledgerOf();
        const ledger = runtime.handle(Ledger);
        const node = yield* ledger.read;
        const posting = yield* Effect.forkChild(ledger.operations.post("wait"));
        yield* turns;
        yield* Fiber.interrupt(posting);
        yield* turns;
        expect({
          value: peek(runtime.realm, node.result),
          state: peek(runtime.realm, ledger.validity.state)._tag,
        }).toEqual({ value: 0, state: "Stale" });
      })
    ));

  test("marks nothing for a call refused at admission, whose body never started", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Ledger, gate } = ledgerOf();
        const ledger = runtime.handle(Ledger);
        yield* ledger.read;
        const first = yield* Effect.forkChild(ledger.operations.rename());
        yield* turns;
        const refused = yield* Effect.exit(ledger.operations.rename());
        const atRefusal = peek(runtime.realm, ledger.validity.state)._tag;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        expect({
          refused: Exit.isFailure(refused),
          atRefusal,
          afterFirst: peek(runtime.realm, ledger.validity.state)._tag,
        }).toEqual({ refused: true, atRefusal: "Current", afterFirst: "Stale" });
      })
    ));

  test("marks nothing for a queued call whose caller left before its body started", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Ledger, gate } = ledgerOf();
        const ledger = runtime.handle(Ledger);
        const node = yield* ledger.read;
        const changes: Array<Frond.RuntimeEvent> = [];
        yield* Effect.forkChild(
          Stream.runForEach(runtime.events, (event) =>
            Effect.sync(() => {
              if (event._tag === "ValidityChanged" || event._tag === "CallStarted") {
                changes.push(event);
              }
            })
          ),
          { startImmediately: true }
        );
        const first = yield* Effect.forkChild(ledger.operations.post("wait"));
        yield* turns;
        const queued = yield* Effect.forkChild(ledger.operations.post("succeed"));
        yield* turns;
        yield* Fiber.interrupt(queued);
        yield* turns;
        const atLeave = peek(runtime.realm, ledger.validity.state)._tag;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        yield* turns;
        expect({
          atLeave,
          value: peek(runtime.realm, node.result),
          seen: changes.map((event) => event._tag),
        }).toEqual({
          atLeave: "Current",
          value: 1,
          seen: ["CallStarted", "ValidityChanged"],
        });
      })
    ));

  test("on a watched node, lands the write and the mark in one update, then refreshes after it", () =>
    clocked((runtime) =>
      Effect.gen(function* () {
        const { Ledger, log, gate } = ledgerOf();
        const ledger = runtime.handle(Ledger);
        const node = yield* ledger.read;
        const unwatch = Realm.watch(
          runtime.realm,
          (read) => read(ledger.state)._tag,
          () => undefined
        );
        const seen: Array<string> = [];
        const unwatchBoth = Realm.watch(
          runtime.realm,
          (read) => `${read(node.result)} ${read(ledger.validity.state)._tag}`,
          (both) => {
            seen.push(both);
          }
        );
        const posting = yield* Effect.forkChild(ledger.operations.post("wait"));
        yield* turns;
        expect(peek(runtime.realm, ledger.validity.state)._tag).toBe("Current");
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(posting);
        yield* turns;
        expect({ seen, refreshes: log.refreshes, seenAtRefresh: log.seenAtRefresh }).toEqual({
          seen: ["1 Stale", "1 Current"],
          refreshes: 1,
          seenAtRefresh: [1],
        });
        unwatchBoth();
        unwatch();
      })
    ));

  test("is refused on a static node", () => {
    const declare = () =>
      Frond.Node(
        {
          name: "Fixed",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<number>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed(0);
            },
            { timeout: "unbounded" }
          ),
          operations: {
            post: Frond.Operation(
              function* () {
                yield* Effect.void;
              },
              // @ts-expect-error a static node has no validity to mark
              { timeout: "unbounded", admission: "queue", invalidates: "always" }
            ),
          },
        }
      );
    expect(declare).toBeFunction();
  });
});
