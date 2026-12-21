import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

const numbers = Frond.Channel.define<number>("numbers");

/** Takes `count` values from `queue`, in the order they arrived. */
const takeMany = <A>(queue: Queue.Queue<A>, count: number): Effect.Effect<ReadonlyArray<A>> =>
  Effect.forEach(Array.from({ length: count }), () => Queue.take(queue));

/** A node whose acquire subscribes to `numbers` and hands each value to `received`. */
const listenerOf = (received: Queue.Queue<number>) =>
  class Listener extends Frond.Node(
    {
      name: "Listener",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          yield* Effect.forkScoped(
            Stream.runForEach(ctx.subscribe(numbers), (value) => Queue.offer(received, value))
          );
          return "listening";
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

describe("a channel", () => {
  test("hands each published value to a subscriber, in the order it was published", async () => {
    const { runtime, failures } = host();
    const received = Effect.runSync(Queue.unbounded<number>());
    await run(runtime.handle(listenerOf(received)).read);
    runtime.publish(numbers, 1);
    runtime.publish(numbers, 2);
    runtime.publish(numbers, 3);
    expect(await run(takeMany(received, 3))).toEqual([1, 2, 3]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("drops a value published with no subscriber, which a later subscription never sees", async () => {
    const { runtime, failures } = host();
    expect(runtime.publish(numbers, 1)).toBeUndefined();
    const seen = await run(
      Effect.gen(function* () {
        const consumer = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(runtime.subscribe(numbers), 1)),
          { startImmediately: true }
        );
        runtime.publish(numbers, 2);
        return yield* Fiber.join(consumer);
      })
    );
    expect(seen).toEqual([2]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("hands values published by an operation and by the host to a host subscription", async () => {
    const { runtime, failures } = host();
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("counter");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          announce: Frond.Operation(
            function* (ctx, value: number) {
              yield* Effect.sync(() => {
                ctx.publish(numbers, value);
              });
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const counter = runtime.handle(Counter);
    const seen = await run(
      Effect.gen(function* () {
        const consumer = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(runtime.subscribe(numbers), 2)),
          { startImmediately: true }
        );
        yield* counter.operations.announce(1);
        runtime.publish(numbers, 2);
        return yield* Fiber.join(consumer);
      })
    );
    expect(seen).toEqual([1, 2]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("ends an acquire's subscription when the node is evicted: its consumer drains and completes", async () => {
    const { runtime, failures } = host();
    const consumed = open();
    let consumer: Fiber.Fiber<ReadonlyArray<number>> | undefined;
    class Listener extends Frond.Node(
      {
        name: "Listener",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            // Detached, so the consumer's exit is its stream's end, not the close of the scope.
            consumer = yield* Effect.forkDetach(Stream.runCollect(ctx.subscribe(numbers)));
            Deferred.doneUnsafe(consumed, Exit.void);
            return "listening";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const listener = runtime.handle(Listener);
    await run(listener.read);
    await run(Deferred.await(consumed));
    runtime.publish(numbers, 1);
    runtime.publish(numbers, 2);
    await run(
      Effect.andThen(
        listener.evict,
        Effect.sync(() => {
          // Published as the evict answers, before the close's fiber has had a turn.
          runtime.publish(numbers, 3);
        })
      )
    );
    const exit = await run(Fiber.await(consumer as Fiber.Fiber<ReadonlyArray<number>>));
    expect(exit).toEqual(Exit.succeed([1, 2]));
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("subscribes from the acquire before the node reads Ready", async () => {
    const { runtime, failures } = host();
    const received = Effect.runSync(Queue.unbounded<number>());
    const first = await run(
      Effect.gen(function* () {
        yield* runtime.handle(listenerOf(received)).read;
        // Published as the read answers, before the consumer's fiber has had a turn.
        runtime.publish(numbers, 7);
        return yield* Queue.take(received);
      })
    );
    expect(first).toBe(7);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("subscribes again in each run of a live body, and ends the run before", async () => {
    const { runtime, failures } = host();
    const attached = Effect.runSync(Queue.unbounded<string>());
    const received = Effect.runSync(Queue.unbounded<string>());
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ filter: "a" })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("feed");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
        live: Frond.Live(function* (ctx) {
          const { filter } = ctx.params;
          const values = ctx.subscribe(numbers);
          yield* Queue.offer(attached, filter);
          yield* Stream.runForEach(values, (value) => Queue.offer(received, `${filter}:${value}`));
        }),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    expect(await run(Queue.take(attached))).toBe("a");
    runtime.publish(numbers, 1);
    expect(await run(Queue.take(received))).toBe("a:1");
    await run(feed.refresh({ filter: "b" }));
    expect(await run(Queue.take(attached))).toBe("b");
    runtime.publish(numbers, 2);
    expect(await run(Queue.take(received))).toBe("b:2");
    await run(runtime.stop);
    expect(await run(Queue.poll(received))).toEqual(Option.none());
    expect(failures).toEqual([]);
  });

  test("ends every subscription on stop, and turns a later publish into a no-op", async () => {
    const { runtime, failures } = host();
    const consumed = open();
    let fromNode: Fiber.Fiber<ReadonlyArray<number>> | undefined;
    class Listener extends Frond.Node(
      {
        name: "Listener",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            fromNode = yield* Effect.forkDetach(Stream.runCollect(ctx.subscribe(numbers)));
            Deferred.doneUnsafe(consumed, Exit.void);
            return "listening";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Listener).read);
    await run(Deferred.await(consumed));
    const fromHost = await run(
      Effect.forkDetach(Stream.runCollect(runtime.subscribe(numbers)), { startImmediately: true })
    );
    runtime.publish(numbers, 1);
    await run(runtime.stop);
    expect(() => runtime.publish(numbers, 2)).not.toThrow();
    expect(await run(Fiber.await(fromHost))).toEqual(Exit.succeed([1]));
    expect(await run(Fiber.await(fromNode as Fiber.Fiber<ReadonlyArray<number>>))).toEqual(
      Exit.succeed([1])
    );
    expect(await run(Stream.runCollect(runtime.subscribe(numbers)))).toEqual([]);
    expect(failures).toEqual([]);
  });

  // Stop clears the registry as it begins, in the same synchronous step that marks the runtime
  // stopping, and a subscription made after that attaches no queue: a publish then has none to
  // reach, whether or not it reads the phase itself.
  test("from the moment stop begins, a new subscription is empty, so a publish then reaches no queue", async () => {
    const { runtime, failures } = host();
    const duringStop: Array<ReadonlyArray<number>> = [];
    class Closer extends Frond.Node(
      {
        name: "Closer",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            // Runs as the runtime's stop closes the incarnation, while the runtime is stopping.
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                runtime.publish(numbers, 2);
                duringStop.push(yield* Stream.runCollect(runtime.subscribe(numbers)));
              })
            );
            return "open";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Closer).read);
    const fromHost = await run(
      Effect.forkDetach(Stream.runCollect(runtime.subscribe(numbers)), { startImmediately: true })
    );
    runtime.publish(numbers, 1);
    await run(runtime.stop);
    expect(await run(Fiber.await(fromHost))).toEqual(Exit.succeed([1]));
    expect(duringStop).toEqual([[]]);
    expect(failures).toEqual([]);
  });

  test("drops its oldest value once a subscription holds its capacity", async () => {
    const { runtime, failures } = host();
    class Holder extends Frond.Node(
      {
        name: "Holder",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ values: Stream.Stream<number, never, never> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ values: ctx.subscribe(numbers, { capacity: 2 }) });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const { values } = (await run(runtime.handle(Holder).read)).result;
    runtime.publish(numbers, 1);
    runtime.publish(numbers, 2);
    runtime.publish(numbers, 3);
    expect(await run(Stream.runCollect(Stream.take(values, 2)))).toEqual([2, 3]);
    expect(() => runtime.subscribe(numbers, { capacity: 0 })).toThrow(RangeError);
    expect(() => runtime.subscribe(numbers, { capacity: 1.5 })).toThrow(RangeError);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is told apart by the object `define` answered, not by its name", async () => {
    const { runtime, failures } = host();
    const twin = Frond.Channel.define<number>("numbers");
    const seen = await run(
      Effect.gen(function* () {
        const consumer = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(runtime.subscribe(numbers), 1)),
          { startImmediately: true }
        );
        runtime.publish(twin, 1);
        runtime.publish(numbers, 2);
        return yield* Fiber.join(consumer);
      })
    );
    expect(seen).toEqual([2]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
  test("ends a live run's subscriptions before the close waits on an interrupted operation", async () => {
    const { runtime, failures } = host();
    const listening = open();
    const entered = open();
    const interrupting = open();
    const drained = open();
    class Listener extends Frond.Node(
      {
        name: "Listener",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("listening");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          yield* Effect.forkScoped(
            Effect.andThen(
              Stream.runDrain(ctx.subscribe(numbers)),
              Deferred.succeed(drained, undefined)
            ),
            { startImmediately: true }
          );
          yield* Deferred.succeed(listening, undefined);
        }),
        operations: {
          // Its interrupt cleanup waits until the live run's consumer has drained its subscription.
          hold: Frond.Operation(
            function* () {
              yield* Effect.onInterrupt(
                Effect.andThen(Deferred.succeed(entered, undefined), Effect.never),
                () =>
                  Effect.andThen(Deferred.succeed(interrupting, undefined), Deferred.await(drained))
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const listener = runtime.handle(Listener);
    await run(listener.read);
    await run(Deferred.await(listening));
    const caller = Effect.runFork(Effect.exit(listener.operations.hold()));
    await run(Deferred.await(entered));
    await run(listener.evict);
    await run(Deferred.await(interrupting));
    await run(turns);
    const drainedBeforeRelease = Deferred.isDoneUnsafe(drained);
    release(drained);
    await run(runtime.stop);
    await run(Fiber.await(caller));
    expect(drainedBeforeRelease).toBe(true);
    expect(failures).toEqual([]);
  });

  test("stops a live run's subscriptions receiving before a watcher of the landed params publishes", async () => {
    const { realm, runtime, failures } = host();
    const runs = Effect.runSync(Queue.unbounded<Stream.Stream<number>>());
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
        live: Frond.Live(function* (ctx) {
          yield* Queue.offer(runs, ctx.subscribe(numbers));
        }),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    const previous = await run(Queue.take(runs));
    runtime.publish(numbers, 1);
    const unwatch = Realm.watch(
      realm,
      (read) => read(feed.params).page,
      (page) => {
        if (page === 2) {
          runtime.publish(numbers, 2);
        }
      }
    );
    await run(feed.refresh({ page: 2 }));
    await run(Effect.asVoid(Queue.take(runs)));
    const seen = await run(Stream.runCollect(previous));
    unwatch();
    await run(runtime.stop);
    expect(seen).toEqual([1]);
    expect(failures).toEqual([]);
  });

  test("keeps a value an operation published though its call then fails", async () => {
    const { runtime, failures } = host();
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("counter");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          announce: Frond.Operation(
            function* (ctx, value: number) {
              yield* Effect.sync(() => {
                ctx.publish(numbers, value);
              });
              return yield* Effect.fail("refused");
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const counter = runtime.handle(Counter);
    const received = Effect.runSync(Queue.unbounded<number>());
    await run(runtime.handle(listenerOf(received)).read);
    const exit = await run(Effect.exit(counter.operations.announce(7)));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await run(takeMany(received, 1))).toEqual([7]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("returns from a publish before any consumer runs, so none runs on the publisher's stack", async () => {
    const { runtime, failures } = host();
    const received: Array<number> = [];
    const consumer = Effect.runFork(
      Stream.runForEach(runtime.subscribe(numbers), (value) =>
        Effect.sync(() => {
          received.push(value);
        })
      )
    );
    await run(turns);
    runtime.publish(numbers, 1);
    expect(received).toEqual([]);
    await run(turns);
    expect(received).toEqual([1]);
    await run(runtime.stop);
    await run(Fiber.join(consumer));
    expect(failures).toEqual([]);
  });

  test("wakes a consumer on the scheduler the runtime runs on, so the test clock tracks it", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const runtime = yield* Testing.start();
          let received = 0;
          const consumer = yield* Effect.forkChild(
            Stream.runForEach(runtime.subscribe(numbers), () =>
              Effect.gen(function* () {
                yield* Effect.yieldNow;
                yield* Effect.sleep("1 second");
                received += 1;
              })
            ),
            { startImmediately: true }
          );
          yield* Effect.forkChild(
            Effect.andThen(
              Effect.sleep("1 second"),
              Effect.sync(() => {
                runtime.publish(numbers, 1);
              })
            ),
            { startImmediately: true }
          );
          yield* TestClock.adjust("2 seconds");
          const observed = received;
          yield* runtime.stop;
          yield* Fiber.interrupt(consumer);
          expect(observed).toBe(1);
        }),
        TestClock.layer()
      )
    ));
});

// Type contracts: each refusal sits beside the body that compiles.
export const contracts = (): unknown => {
  const words = Frond.Channel.define<string>("words");
  class Typed extends Frond.Node(
    {
      name: "Typed",
      key: Frond.Key.singleton(),
      result:
        Frond.Result.type<
          readonly [Stream.Stream<string, never, never>, Stream.Stream<number, never, never>]
        >(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          ctx.publish(words, "acquired");
          // @ts-expect-error a channel carries only its declared type
          ctx.publish(words, 1);
          const values: Stream.Stream<string> = ctx.subscribe(words);
          // @ts-expect-error a subscription answers the channel's type
          const mistyped: Stream.Stream<number> = ctx.subscribe(words);
          return yield* Effect.succeed([values, mistyped] as const);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        say: Frond.Operation(
          function* (ctx) {
            ctx.publish(words, "said");
            // @ts-expect-error an operation publishes but does not subscribe
            ctx.subscribe(words);
            yield* Effect.void;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* (ctx) {
          ctx.publish(words, "refreshed");
          // @ts-expect-error a refresh publishes but does not subscribe
          ctx.subscribe(words);
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      live: Frond.Live(function* (ctx) {
        ctx.publish(words, "live");
        const values: Stream.Stream<string> = ctx.subscribe(words, { capacity: 8 });
        yield* Stream.runDrain(values);
      }),
    }
  ) {}
  const hosted = Effect.map(
    Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }),
    (runtime) => {
      runtime.publish(words, "hosted");
      // @ts-expect-error the host publishes the channel's type too
      runtime.publish(words, 1);
      const values: Stream.Stream<string> = runtime.subscribe(words);
      return [runtime.handle(Typed), values] as const;
    }
  );
  return hosted;
};
