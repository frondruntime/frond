import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Duration, Effect, Exit, Fiber } from "effect";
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
              ctx.update((_read, write) => {
                write(ctx.result.count, 1);
              });
              yield* Effect.never;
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
