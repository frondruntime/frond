import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing, type TestRuntime } from "../../src/testing";
import { readyResult } from "../readyResult";
import { host, open, run, turns } from "./runtimeTestFixtures";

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

const failedWithTimeout = <A>(
  after: Duration.Input
): Exit.Exit<A, Frond.ReadError<Frond.TimedOut>> =>
  Exit.fail({
    _tag: "Failed",
    failure: new Frond.TimedOut({ timeout: Duration.fromInputUnsafe(after) }),
  });

describe("timeout", () => {
  test("an acquire past its timeout runs its finalizers, fails with TimedOut, and a retry recovers it", () => {
    const log: Array<string> = [];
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
            yield* Effect.addFinalizer(() => Effect.sync(() => log.push(`released ${attempts}`)));
            if (attempts === 1) {
              yield* Effect.onInterrupt(Effect.never, () =>
                Effect.sync(() => log.push("interrupted"))
              );
            }
            return attempts;
          },
          { timeout: "1 second" }
        ),
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const desk = runtime.handle(Desk);
        const reading = yield* Effect.forkChild(Effect.exit(desk.read), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("999 millis");
        expect(reading.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect(yield* Fiber.join(reading)).toEqual(failedWithTimeout("1 second"));
        yield* turns;
        expect(log).toEqual(["interrupted", "released 1"]);
        expect(readyResult(peek(runtime.realm, desk.state))).toEqual({
          _tag: "Failed",
          failure: new Frond.TimedOut({ timeout: Duration.seconds(1) }),
        });

        yield* desk.retry;
        expect((yield* desk.read).result).toBe(2);
      })
    );
  });

  test("an acquire that ends in time answers its value, and its timeout ends with it", () => {
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.sleep("500 millis");
            return "desk";
          },
          { timeout: "1 second" }
        ),
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const desk = runtime.handle(Desk);
        const reading = yield* Effect.forkChild(desk.read, { startImmediately: true });
        yield* turns;
        yield* TestClock.adjust("500 millis");
        expect((yield* Fiber.join(reading)).result).toBe("desk");
        yield* TestClock.adjust("1 second");
        expect(readyResult(peek(runtime.realm, desk.state))).toEqual({
          _tag: "Ready",
          value: "desk",
        });
      })
    );
  });

  test("an operation past its timeout fails with TimedOut and frees the lane, the node still Ready", () => {
    const log: Array<string> = [];
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ count: 0 });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          hang: Frond.Operation(
            function* () {
              yield* Effect.onInterrupt(Effect.never, () =>
                Effect.sync(() => log.push("interrupted"))
              );
            },
            { admission: "queue", timeout: "2 seconds" }
          ),
          bump: Frond.Operation(
            function* (ctx) {
              return yield* Effect.succeed(ctx.result.count + 1);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const counter = runtime.handle(Counter);
        yield* counter.read;
        const hanging = yield* Effect.forkChild(Effect.exit(counter.operations.hang()), {
          startImmediately: true,
        });
        const queued = yield* Effect.forkChild(counter.operations.bump(), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("2 seconds");
        expect(yield* Fiber.join(hanging)).toEqual(failedWithTimeout("2 seconds"));
        expect(log).toEqual(["interrupted"]);
        expect(yield* Fiber.join(queued)).toBe(1);
        expect(readyResult(peek(runtime.realm, counter.state))._tag).toBe("Ready");
      })
    );
  });

  test("an operation past its timeout lands none of the writes its body staged", () => {
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ count: Box.make(ctx.realm, 0) });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  yield* Frond.Journal.update(stage, (_read, write) => {
                    write(ctx.result.count, 1);
                  });
                  return yield* Effect.never;
                })
              );
            },
            { admission: "queue", timeout: "2 seconds" }
          ),
        },
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const counter = runtime.handle(Counter);
        const { count } = (yield* counter.read).result;
        const saving = yield* Effect.forkChild(Effect.exit(counter.operations.save()), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("2 seconds");
        expect(yield* Fiber.join(saving)).toEqual(failedWithTimeout("2 seconds"));
        yield* turns;
        expect(peek(runtime.realm, count)).toBe(0);
      })
    );
  });

  test("a refresh past its timeout fails with TimedOut and leaves the params as they were", () => {
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ page: number }>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ page: ctx.params.page });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.never;
          },
          { timeout: 300 }
        ),
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const orders = runtime.handle(Orders);
        yield* orders.read;
        const refreshing = yield* Effect.forkChild(Effect.exit(orders.refresh({ page: 2 })), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("300 millis");
        expect(yield* Fiber.join(refreshing)).toEqual(failedWithTimeout(300));
        expect(peek(runtime.realm, orders.params)).toEqual({ page: 1 });
        expect(peek(runtime.realm, orders.refreshState)).toEqual({
          _tag: "Failed",
          failure: new Frond.TimedOut({ timeout: Duration.millis(300) }),
        });
      })
    );
  });

  test("a refresh runs under its own timeout, never the acquire's", () => {
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ page: number }>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ page: ctx.params.page });
          },
          { timeout: "1 second" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.never;
          },
          { timeout: "200 millis" }
        ),
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const orders = runtime.handle(Orders);
        yield* orders.read;
        const refreshing = yield* Effect.forkChild(Effect.exit(orders.refresh({ page: 2 })), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("200 millis");
        expect(yield* Fiber.join(refreshing)).toEqual(failedWithTimeout("200 millis"));
        expect(peek(runtime.realm, orders.params)).toEqual({ page: 1 });
      })
    );
  });

  test("a refresh's own unbounded overrides the acquire's timeout", () => {
    const gate = Deferred.makeUnsafe<void>();
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ page: number }>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ page: ctx.params.page });
          },
          { timeout: "200 millis" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Deferred.await(gate);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const orders = runtime.handle(Orders);
        yield* orders.read;
        const refreshing = yield* Effect.forkChild(Effect.exit(orders.refresh({ page: 2 })), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("1 hour");
        expect(refreshing.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(gate, undefined);
        expect(yield* Fiber.join(refreshing)).toEqual(Exit.void);
        expect(peek(runtime.realm, orders.params)).toEqual({ page: 2 });
      })
    );
  });

  test("an unbounded operation bounds its own request with Frond.timeout", () => {
    const answered = Deferred.makeUnsafe<string>();
    class Checkout extends Frond.Node(
      {
        name: "Checkout",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<object>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({});
          },
          { timeout: "unbounded" }
        ),
        operations: {
          pay: Frond.Operation(
            function* () {
              // The person takes as long as they take; the request after them is bounded.
              const token = yield* Deferred.await(answered);
              return yield* Frond.timeout(
                Effect.andThen(Effect.never, Effect.succeed(token)),
                "15 seconds"
              );
            },
            { admission: "reject", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    return clocked((runtime) =>
      Effect.gen(function* () {
        const checkout = runtime.handle(Checkout);
        yield* checkout.read;
        const paying = yield* Effect.forkChild(Effect.exit(checkout.operations.pay()), {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("1 hour");
        expect(paying.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(answered, "token");
        yield* turns;
        yield* TestClock.adjust("15 seconds");
        expect(yield* Fiber.join(paying)).toEqual(failedWithTimeout("15 seconds"));
      })
    );
  });

  test("Frond.timeout dies with a RangeError on a duration that is not positive and finite", async () => {
    const exit = await Effect.runPromise(Effect.exit(Frond.timeout(Effect.void, 0)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(RangeError);
  });

  test("refuses an acquire, a refresh or an operation that declares no timeout where it is declared", () => {
    type Declare = (body: unknown, options?: unknown) => unknown;
    const body = function* () {
      return yield* Effect.succeed(1);
    };
    // The options are left out or empty on purpose, so the checker's refusal is cast away.
    const acquire = Frond.Acquire as Declare;
    expect(() => acquire(body)).toThrow(
      new TypeError(
        `frond: an acquire declares no timeout; give it a duration, or "unbounded" for none`
      )
    );
    expect(() => acquire(body, {})).toThrow(TypeError);
    expect(() => (Frond.Operation as Declare)(body, { admission: "queue" })).toThrow(TypeError);
    expect(() => (Frond.Refresh as Declare)(body)).toThrow(TypeError);
  });

  test("refuses a timeout that is not a positive finite duration where it is declared", () => {
    for (const timeout of [0, -1, "Infinity", Number.NaN] as const) {
      expect(
        () =>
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
                { timeout: timeout as Frond.Timeout }
              ),
            }
          ) {}
      ).toThrow(RangeError);
    }
  });
  // The real clock: the work spends real time on the CPU, which a test clock does not see.
  test("an operation whose body yields as it works fails with TimedOut at its timeout, as Frond.timeout does", async () => {
    const work = Effect.gen(function* () {
      const start = performance.now();
      do {
        const chunk = performance.now();
        while (performance.now() - chunk < 0.3) {
          // A chunk of work that holds the CPU for 0.3 milliseconds before it yields.
        }
        yield* Effect.yieldNow;
      } while (performance.now() - start < 60);
      return Math.floor(performance.now() - start);
    });
    class FileIndex extends Frond.Node(
      { name: "FileIndex", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "1 second" }
        ),
        operations: {
          scan: Frond.Operation(
            function* () {
              return yield* work;
            },
            { admission: "queue", timeout: "10 millis" }
          ),
        },
      }
    ) {}
    const runtime = await Effect.runPromise(
      Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "1 second" })
    );
    try {
      const file = runtime.handle(FileIndex);
      await Effect.runPromise(file.read);
      const direct = await Effect.runPromise(Effect.flip(Frond.timeout(work, "10 millis")));
      expect(direct._tag).toBe("TimedOut");
      expect(await Effect.runPromise(Effect.exit(file.operations.scan()))).toEqual(
        failedWithTimeout("10 millis")
      );
    } finally {
      await Effect.runPromise(runtime.stop);
    }
  });
});

/** Runs a test body on a test runtime with `closeTimeout`, under the test clock, and answers how its stop ended. */
const closing = (
  closeTimeout: Frond.Timeout,
  body: (runtime: TestRuntime) => Effect.Effect<void, unknown>
): Promise<Exit.Exit<void>> =>
  Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const runtime = yield* Testing.start({ closeTimeout });
        yield* body(runtime);
        return yield* Effect.exit(runtime.stop);
      }),
      TestClock.layer()
    )
  );

/** A node whose first incarnation's finalizer waits on `first`; every later one releases at once. */
const closingOn = (first: Effect.Effect<void>, closeTimeout?: Frond.Timeout) => {
  let incarnations = 0;
  return class Socket extends Frond.Node(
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
          yield* Effect.addFinalizer(() => (mine === 1 ? first : Effect.void));
          return mine;
        },
        closeTimeout === undefined
          ? { timeout: "unbounded" }
          : { timeout: "unbounded", closeTimeout }
      ),
    }
  ) {};
};

/** Whether `exit` is a test stop that failed on the one close past its limit, and on nothing else. */
const closeTimedOut = (exit: Exit.Exit<void>): boolean => {
  const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  return (
    failure instanceof AggregateError &&
    failure.errors.length === 1 &&
    failure.errors[0] instanceof Frond.TimedOut
  );
};

describe("close time limit", () => {
  test("a close past the runtime's limit ends there: the next read gets a new incarnation, the overrun is reported, and stop does not wait for it", async () => {
    const Socket = closingOn(Effect.never);
    const stopped = await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        const socket = runtime.handle(Socket);
        expect((yield* socket.read).result).toBe(1);
        yield* socket.evict;
        const reading = yield* Effect.forkChild(socket.read, { startImmediately: true });
        yield* turns;
        yield* TestClock.adjust("999 millis");
        expect(reading.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect((yield* Fiber.join(reading)).result).toBe(2);
        yield* turns;
        expect(runtime.reported.map((report) => [report.outcome, report.work.kind])).toEqual([
          ["Defect", "close"],
        ]);
      })
    );
    expect(closeTimedOut(stopped)).toBe(true);
  });

  test("a node's own close limit overrides the runtime's", async () => {
    const Socket = closingOn(Effect.never, "1 second");
    const stopped = await closing("unbounded", (runtime) =>
      Effect.gen(function* () {
        const socket = runtime.handle(Socket);
        yield* socket.read;
        yield* socket.evict;
        const reading = yield* Effect.forkChild(socket.read, { startImmediately: true });
        yield* turns;
        yield* TestClock.adjust("1 second");
        expect((yield* Fiber.join(reading)).result).toBe(2);
      })
    );
    expect(closeTimedOut(stopped)).toBe(true);
  });

  test("a close that ends within its limit reports nothing, and its finalizers' time counts toward it", async () => {
    const Socket = closingOn(Effect.sleep("600 millis"));
    const stopped = await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        const socket = runtime.handle(Socket);
        yield* socket.read;
        yield* socket.evict;
        const reading = yield* Effect.forkChild(socket.read, { startImmediately: true });
        yield* turns;
        yield* TestClock.adjust("599 millis");
        expect(reading.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect((yield* Fiber.join(reading)).result).toBe(2);
        expect(runtime.reported).toEqual([]);
      })
    );
    expect(Exit.isSuccess(stopped)).toBe(true);
  });

  test("the limit covers stopping the running operation and the finalizers together", async () => {
    let incarnations = 0;
    class Printer extends Frond.Node(
      {
        name: "Printer",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            incarnations += 1;
            const mine = incarnations;
            yield* Effect.addFinalizer(() =>
              mine === 1 ? Effect.sleep("600 millis") : Effect.void
            );
            return mine;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          print: Frond.Operation(
            function* () {
              // Its own cleanup takes 600 ms once it is interrupted.
              return yield* Effect.onInterrupt(Effect.never, () => Effect.sleep("600 millis"));
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const stopped = await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        const printer = runtime.handle(Printer);
        yield* printer.read;
        yield* Effect.forkChild(Effect.exit(printer.operations.print()), {
          startImmediately: true,
        });
        yield* turns;
        yield* printer.evict;
        const reading = yield* Effect.forkChild(printer.read, { startImmediately: true });
        yield* turns;
        yield* TestClock.adjust("999 millis");
        expect(reading.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect((yield* Fiber.join(reading)).result).toBe(2);
      })
    );
    expect(closeTimedOut(stopped)).toBe(true);
  });

  test("a call's finalizer that outlives the limit has its caller answered at the limit", async () => {
    let answered: string | undefined;
    class Stuck extends Frond.Node(
      { name: "Stuck", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          hold: Frond.Operation(
            function* () {
              return yield* Effect.onInterrupt(Effect.never, () => Effect.never);
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const stopped = await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        const stuck = runtime.handle(Stuck);
        yield* stuck.read;
        const call = yield* Effect.forkChild(
          Effect.flatMap(Effect.flip(stuck.operations.hold()), (error) =>
            Effect.sync(() => {
              answered = error._tag === "Interrupted" ? error.reason : error._tag;
            })
          ),
          { startImmediately: true }
        );
        yield* turns;
        yield* stuck.evict;
        yield* turns;
        yield* TestClock.adjust("999 millis");
        expect(answered).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(call);
        expect(answered).toBe("Evicted");
      })
    );
    expect(closeTimedOut(stopped)).toBe(true);
  });

  test("a call whose finalizer outlives the limit at stop has its caller answered before stop answers", async () => {
    const { runtime } = host();
    const log: Array<string> = [];
    const started = open();
    class Desk extends Frond.Node(
      { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded", closeTimeout: "20 millis" }
        ),
        operations: {
          send: Frond.Operation(
            function* () {
              yield* Effect.addFinalizer(() => Effect.never);
              yield* Deferred.succeed(started, undefined);
              yield* Effect.never;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const sending = Effect.runFork(
      Effect.tap(Effect.flip(desk.operations.send()), (error) =>
        Effect.sync(() => log.push(error._tag === "Interrupted" ? error.reason : error._tag))
      )
    );
    await run(Deferred.await(started));
    await run(
      Effect.andThen(
        runtime.stop,
        Effect.sync(() => log.push("stopped"))
      )
    );
    await run(Fiber.await(sending));
    expect(log).toEqual(["Stopped", "stopped"]);
  });

  test("a dependent stuck closing releases its dependency at its limit, and the dependency and its other dependents read again", async () => {
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("token");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let feeds = 0;
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            feeds += 1;
            const mine = feeds;
            yield* Effect.addFinalizer(() => (mine === 1 ? Effect.never : Effect.void));
            return mine;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Inbox extends Frond.Node(
      {
        name: "Inbox",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("inbox");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const stopped = await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        yield* runtime.handle(Feed).read;
        yield* runtime.handle(Inbox).read;
        yield* runtime.handle(Session).evict;
        const inbox = yield* Effect.forkChild(runtime.handle(Inbox).read, {
          startImmediately: true,
        });
        const session = yield* Effect.forkChild(runtime.handle(Session).read, {
          startImmediately: true,
        });
        yield* turns;
        yield* TestClock.adjust("999 millis");
        expect(inbox.pollUnsafe()).toBeUndefined();
        expect(session.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect((yield* Fiber.join(inbox)).result).toBe("inbox");
        expect((yield* Fiber.join(session)).result).toBe("token");
        expect((yield* runtime.handle(Feed).read).result).toBe(2);
      })
    );
    expect(closeTimedOut(stopped)).toBe(true);
  });

  // The first incarnation's call hangs in its cleanup past the limit, so that close gives up and
  // the second incarnation is acquired while the first one's cleanup still runs. A later close of
  // the second incarnation, by an evict or by stop, ends that incarnation alone: it never waits on
  // the first one's cleanup, releases the second scope within its own limit, and is never
  // reported as an overrun. The control runs a call on the second incarnation before stopping.
  for (const later of ["evict", "stop", "stop after a call on the next incarnation"] as const) {
    test(`a close by ${later} after a close gave up at its limit waits on none of the earlier incarnation's cleanup`, async () => {
      const released: Array<number> = [];
      let incarnations = 0;
      let readings: { readonly before: ReadonlyArray<number>; readonly overruns: unknown } = {
        before: [],
        overruns: [],
      };
      await closing("1 second", (runtime) =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          class Session extends Frond.Node(
            { name: "Session", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
            {
              acquire: Frond.Acquire(
                function* () {
                  incarnations += 1;
                  const mine = incarnations;
                  yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                      released.push(mine);
                    })
                  );
                  return mine;
                },
                { timeout: "5 seconds" }
              ),
              operations: {
                ping: Frond.Operation(
                  function* () {
                    yield* Effect.void;
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
                send: Frond.Operation(
                  function* () {
                    // Its cleanup waits on the gate, which opens only after every reading.
                    yield* Effect.addFinalizer(() => Deferred.await(gate));
                    yield* Deferred.succeed(started, undefined);
                    yield* Effect.never;
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
              },
            }
          ) {}
          const session = runtime.handle(Session);
          const sending = yield* Effect.forkChild(Effect.flip(session.operations.send()));
          yield* Deferred.await(started);
          yield* session.evict;
          const next = yield* Effect.forkChild(session.read, { startImmediately: true });
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(sending);
          expect((yield* Fiber.join(next)).result).toBe(2);
          if (later === "stop after a call on the next incarnation") {
            yield* session.operations.ping();
          }
          yield* Effect.forkChild(Effect.exit(later === "evict" ? session.evict : runtime.stop));
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* turns;
          readings = {
            before: released.slice(),
            overruns: runtime.reported.map((report) => [
              report.work.kind,
              report.node?.incarnation,
            ]),
          };
          yield* Deferred.succeed(gate, undefined);
          yield* turns;
        })
      );
      // The second scope was released before the first one's gate opened, and only the first
      // incarnation's close overran its limit.
      expect(readings).toEqual({ before: [2], overruns: [["close", 1]] });
    });
  }

  // The first incarnation's call hangs in its cleanup past the limit, and that cleanup finishes
  // while a call runs on the second incarnation. The late cleanup touches nothing of the second
  // incarnation: its box and its busy state stay the second call's, that call lands or is
  // interrupted as it would be alone, each scope is released once, and each call ends once.
  for (const second of ["ends", "is interrupted"] as const) {
    test(`a cleanup that finishes late, while the next incarnation's call runs and then ${second}, leaves that incarnation alone`, async () => {
      const released: Array<number> = [];
      let incarnations = 0;
      const stopped = await closing("1 second", (runtime) =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          const saveStarted = yield* Deferred.make<void>();
          const finish = yield* Deferred.make<void>();
          class Session extends Frond.Node(
            {
              name: "Session",
              key: Frond.Key.singleton(),
              result: Frond.Result.type<{ readonly price: Box<number> }>(),
            },
            {
              acquire: Frond.Acquire(
                function* (ctx) {
                  incarnations += 1;
                  const mine = incarnations;
                  yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                      released.push(mine);
                    })
                  );
                  return { price: Box.make(ctx.realm, mine) };
                },
                { timeout: "5 seconds" }
              ),
              operations: {
                save: Frond.Operation(
                  function* (ctx) {
                    return yield* Frond.Journal.stage((stage) =>
                      Effect.gen(function* () {
                        yield* Frond.Journal.update(stage, (_read, write) => {
                          write(ctx.result.price, 20);
                        });
                        yield* Deferred.succeed(saveStarted, undefined);
                        yield* Deferred.await(finish);
                      })
                    );
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
                send: Frond.Operation(
                  function* (ctx) {
                    return yield* Frond.Journal.stage((stage) =>
                      Effect.gen(function* () {
                        yield* Frond.Journal.update(stage, (_read, write) => {
                          write(ctx.result.price, 10);
                        });
                        yield* Effect.addFinalizer(() => Deferred.await(gate));
                        yield* Deferred.succeed(started, undefined);
                        return yield* Effect.never;
                      })
                    );
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
              },
            }
          ) {}
          const session = runtime.handle(Session);
          const sending = yield* Effect.forkChild(Effect.flip(session.operations.send()));
          yield* Deferred.await(started);
          yield* session.evict;
          const next = yield* Effect.forkChild(session.read, { startImmediately: true });
          yield* turns;
          yield* TestClock.adjust("1 second");
          yield* Fiber.join(sending);
          const { price } = (yield* Fiber.join(next)).result;
          const saving = yield* Effect.forkChild(Effect.exit(session.operations.save()));
          yield* Deferred.await(saveStarted);
          yield* Deferred.succeed(gate, undefined);
          yield* turns;
          const during = Realm.untracked(runtime.realm, (read) => [
            read(price),
            read(session.busy),
          ]);
          if (second === "ends") {
            yield* Deferred.succeed(finish, undefined);
          } else {
            yield* Fiber.interrupt(saving);
          }
          yield* Fiber.await(saving);
          yield* Testing.settle(runtime);
          const after = Realm.untracked(runtime.realm, (read) => [read(price), read(session.busy)]);
          expect({ during, after }).toEqual({
            during: [2, true],
            after: [second === "ends" ? 20 : 2, false],
          });
          const [hung = 0, later = 0] = runtime.collected.flatMap((event) =>
            event._tag === "CallStarted" ? [event.incarnation] : []
          );
          expect(later).not.toBe(hung);
          expect(
            runtime.collected.flatMap((event) =>
              event._tag === "CallEnded" ? [[event.incarnation, event.end]] : []
            )
          ).toEqual([
            [hung, "Interrupted"],
            [later, second === "ends" ? "Success" : "Interrupted"],
          ]);
          expect(
            runtime.reported.map((report) => [report.work.kind, report.node?.incarnation])
          ).toEqual([["close", hung]]);
        })
      );
      expect(closeTimedOut(stopped)).toBe(true);
      expect(released).toEqual([1, 2]);
    });
  }

  // The first incarnation's call hangs in its cleanup past the limit, so that close gives up and
  // the second incarnation is acquired while the first one's cleanup still runs. The live body
  // records its incarnation every 100 ms: once the close starts, the first incarnation's live body
  // records nothing more, and after the give-up only the second incarnation's live body records.
  test("the live body of an incarnation stops when its close starts, though its call's cleanup hangs past the limit", async () => {
    const ticks: Array<number> = [];
    let incarnations = 0;
    let readings: {
      readonly whileClosing: ReadonlyArray<number>;
      readonly afterGiveUp: ReadonlyArray<number>;
    } = { whileClosing: [], afterGiveUp: [] };
    await closing("1 second", (runtime) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        class Session extends Frond.Node(
          { name: "Session", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
          {
            acquire: Frond.Acquire(
              function* () {
                incarnations += 1;
                return yield* Effect.succeed(incarnations);
              },
              { timeout: "5 seconds" }
            ),
            live: Frond.Live(function* (ctx) {
              while (true) {
                yield* Effect.sleep("100 millis");
                ticks.push(ctx.result);
              }
            }),
            operations: {
              send: Frond.Operation(
                function* () {
                  // Its cleanup waits on the gate, which opens only after every reading.
                  yield* Effect.addFinalizer(() => Deferred.await(gate));
                  yield* Deferred.succeed(started, undefined);
                  yield* Effect.never;
                },
                { timeout: "unbounded", admission: "queue" }
              ),
            },
          }
        ) {}
        const session = runtime.handle(Session);
        const sending = yield* Effect.forkChild(Effect.flip(session.operations.send()));
        yield* Deferred.await(started);
        yield* session.evict;
        const next = yield* Effect.forkChild(session.read, { startImmediately: true });
        yield* turns;
        const atEvict = ticks.length;
        yield* TestClock.adjust("300 millis");
        yield* turns;
        const whileClosing = ticks.slice(atEvict);
        yield* TestClock.adjust("700 millis");
        yield* Fiber.join(sending);
        expect((yield* Fiber.join(next)).result).toBe(2);
        yield* turns;
        const atGiveUp = ticks.length;
        yield* TestClock.adjust("300 millis");
        yield* turns;
        readings = { whileClosing, afterGiveUp: ticks.slice(atGiveUp) };
        yield* Deferred.succeed(gate, undefined);
        yield* turns;
      })
    );
    expect(readings).toEqual({ whileClosing: [], afterGiveUp: [2, 2, 2] });
  });

  test("refuses a runtime that declares no close limit, and a close limit that is not a positive finite duration", async () => {
    const start = (options: unknown) =>
      Effect.runPromise(
        Effect.exit(Frond.Runtime.start(options as Parameters<typeof Frond.Runtime.start>[0]))
      ).then((exit) => (Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined));
    expect(await start({ realm: Realm.make() })).toBeInstanceOf(TypeError);
    expect(await start({ realm: Realm.make(), closeTimeout: 0 })).toBeInstanceOf(RangeError);
    expect(() =>
      Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded", closeTimeout: -1 }
      )
    ).toThrow(RangeError);
  });
});

// Type contracts: each refusal sits beside the code that compiles.
export const contracts = (runtime: Frond.Runtime) => {
  Frond.Node(
    {
      name: "Undeclared",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        // @ts-expect-error every acquire declares its timeout, or "unbounded"
        {}
      ),
    }
  );
  Frond.Node(
    {
      name: "UndeclaredRefresh",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "5 seconds" }
      ),
      // @ts-expect-error every refresh declares its own timeout, never the acquire's
      refresh: Frond.Refresh(function* () {}),
    }
  );
  Frond.Node(
    {
      name: "Infinite",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        // @ts-expect-error an infinite timeout is spelled "unbounded"
        { timeout: "Infinity" }
      ),
    }
  );
  Frond.Node(
    {
      name: "OperationUndeclared",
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
        // @ts-expect-error every operation declares its timeout, or "unbounded"
        book: Frond.Operation(function* () {}, { admission: "queue" }),
      },
    }
  );
  // A refresh with a timeout can fail with `TimedOut`, whatever its acquire declares.
  Frond.Node(
    {
      name: "BoundedRefresh",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(function* () {}, { timeout: "5 seconds" }),
    }
  );
  Frond.Node(
    {
      name: "UnboundedRefresh",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "5 seconds" }
      ),
      refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
    }
  );
  // Frond.timeout adds TimedOut to the step it bounds.
  const step: Effect.Effect<number, Frond.TimedOut> = Frond.timeout(Effect.succeed(1), "1 second");
  void step;
  class Bounded extends Frond.Node(
    {
      name: "Bounded",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "5 seconds" }
      ),
      operations: {
        bounded: Frond.Operation(
          function* (ctx, input: number) {
            return yield* Effect.succeed(ctx.result + input);
          },
          { admission: "queue", timeout: "1 second" }
        ),
        open: Frond.Operation(
          function* (ctx) {
            return yield* Effect.succeed(ctx.result);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  class Open extends Frond.Node(
    {
      name: "Open",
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
  const bounded = runtime.handle(Bounded);
  const read: Effect.Effect<
    { readonly result: number },
    Frond.ReadError<Frond.TimedOut | Frond.NodeConstructionFailed>
  > = bounded.read;
  const call: Effect.Effect<
    number,
    Frond.ReadError<Frond.TimedOut | Frond.NodeConstructionFailed>
  > = bounded.operations.bounded(1);
  // @ts-expect-error an acquire with a timeout can fail with TimedOut
  // @effect-diagnostics-next-line missingEffectError:off
  const unbounded: Effect.Effect<
    { readonly result: number },
    Frond.ReadError<Frond.NodeConstructionFailed>
  > = bounded.read;
  // An acquire without a timeout cannot; any node class's constructor may throw.
  const open: Effect.Effect<
    { readonly result: number },
    Frond.ReadError<Frond.NodeConstructionFailed>
  > = runtime.handle(Open).read;
  return [read, call, unbounded, open] as const;
};
