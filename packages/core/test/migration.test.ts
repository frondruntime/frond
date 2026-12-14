// Migration proofs: one test per capability of Frond 0.5 to 0.7 that 1.0 does not carry as such,
// because something 1.0 already has covers the need. Each test is written as an app moving to 1.0
// would write it, against the public surface alone, so a capability lost by a later change fails
// here by the name of the 0.x feature it replaced.
import { describe, expect, test } from "bun:test";
import { Box, Program, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../src/index";
import { Testing } from "../src/testing";

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** Lets forked fibers run, for a box a live body writes, which no event announces. */
const turns = Effect.gen(function* () {
  for (let index = 0; index < 20; index += 1) {
    yield* Effect.yieldNow;
  }
});

const peek = <A>(realm: Realm, value: Box<A>): A => Realm.untracked(realm, (read) => read(value));

/** A server the nodes below fetch from: each fetch answers the next number. */
const server = () => {
  let fetches = 0;
  return {
    fetch: Effect.sync(() => {
      fetches += 1;
      return fetches;
    }),
    fetches: () => fetches,
  };
};

class Refused {
  readonly _tag = "Refused";
}

describe("0.x Key.structure projection (key: args => Key.structure({ ... }))", () => {
  test("a field the 0.x key function left out moves to params, which one instance holds", async () => {
    const seen: Array<string> = [];
    // 0.x: `key: (args) => Frond.Key.structure({ status: args.status })` over `{ status, sort }`.
    // 1.0: every field of a key names the instance, so `sort` is a param of the `status` instance.
    class Positions extends Frond.Node(
      {
        name: "Positions",
        key: Frond.Key.structure<{ readonly status: string }>(),
        result: Frond.Result.type<Box<string>>(),
        params: Frond.Params((): { readonly sort: string } => ({ sort: "date" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            seen.push(`${ctx.key.status} by ${ctx.params.sort}`);
            return yield* Effect.succeed(
              Box.make(ctx.realm, `${ctx.key.status} by ${ctx.params.sort}`)
            );
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            seen.push(`${ctx.key.status} by ${ctx.params.sort}`);
            const text = `${ctx.key.status} by ${ctx.params.sort}`;
            ctx.update((_read, write) => {
              write(ctx.result, text);
            });
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const realm = Realm.make();
    const runtime = await run(Frond.Runtime.start({ closeTimeout: "unbounded", realm }));
    const open = runtime.handle(Positions, { status: "open" });
    const node = await run(open.read);
    expect(peek(realm, node.result)).toBe("open by date");
    await run(open.refresh({ sort: "size" }));
    expect(peek(realm, node.result)).toBe("open by size");
    expect(
      peek(realm, (await run(runtime.handle(Positions, { status: "closed" }).read)).result)
    ).toBe("closed by date");
    expect(seen).toEqual(["open by date", "open by size", "closed by date"]);
    await run(runtime.stop);
  });
});

describe("0.x result validity (Static, Manual, TimeBound, Stale, Expired)", () => {
  test("TimeBound staleAfter and expireAfter: a live body marks the result stale, then fetches it again", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          const rates = server();
          class Rate extends Frond.Node(
            {
              name: "Rate",
              key: Frond.Key.singleton(),
              result: Frond.Result.type<{ rate: Box<number>; stale: Box<boolean> }>(),
            },
            {
              acquire: Frond.Acquire(
                function* (ctx) {
                  const rate = yield* rates.fetch;
                  return { rate: Box.make(ctx.realm, rate), stale: Box.make(ctx.realm, false) };
                },
                { timeout: "unbounded" }
              ),
              live: Frond.Live(function* (ctx) {
                yield* Effect.forever(
                  Effect.gen(function* () {
                    yield* Effect.sleep("30 seconds");
                    ctx.update((_read, write) => {
                      write(ctx.result.stale, true);
                    });
                    yield* Effect.sleep("30 seconds");
                    const rate = yield* rates.fetch;
                    ctx.update((_read, write) => {
                      write(ctx.result.rate, rate);
                      write(ctx.result.stale, false);
                    });
                  })
                );
              }),
            }
          ) {}
          const runtime = yield* Testing.start();
          const value = (yield* runtime.handle(Rate).read).result;
          yield* runtime.awaitEvent((event) => event._tag === "LiveStarted");
          yield* turns;
          const seen = () => [peek(runtime.realm, value.rate), peek(runtime.realm, value.stale)];
          expect(seen()).toEqual([1, false]);

          yield* TestClock.adjust("30 seconds");
          yield* turns;
          expect(seen()).toEqual([1, true]);

          yield* TestClock.adjust("30 seconds");
          yield* turns;
          expect(seen()).toEqual([2, false]);
          expect(rates.fetches()).toBe(2);
          yield* runtime.stop;
        }),
        TestClock.layer()
      )
    ));

  test("Expired: an evict ends the incarnation, and the next read acquires again", async () => {
    const rates = server();
    class Rate extends Frond.Node(
      {
        name: "Rate",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* rates.fetch;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const rate = runtime.handle(Rate);
    expect((await run(rate.read)).result).toBe(1);
    await run(rate.evict);
    expect((await run(rate.read)).result).toBe(2);
    // The read was issued before the evict's close ended, so it kept the instance: the second
    // acquire is the same instance's next incarnation.
    const acquired = runtime.collected.filter((event) => event._tag === "AcquireEnded");
    expect(
      acquired.map((event) => ("incarnation" in event ? [event.instance, event.incarnation] : []))
    ).toEqual([
      [1, 1],
      [1, 2],
    ]);
  });

  test("Manual: a refresh fetches again into the result the acquire made", async () => {
    const rates = server();
    class Rate extends Frond.Node(
      {
        name: "Rate",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ rate: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return { rate: Box.make(ctx.realm, yield* rates.fetch) };
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            const rate = yield* rates.fetch;
            ctx.update((_read, write) => {
              write(ctx.result.rate, rate);
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const rate = runtime.handle(Rate);
    const value = (await run(rate.read)).result;
    await run(rate.refresh());
    expect((await run(rate.read)).result).toBe(value);
    expect(peek(runtime.realm, value.rate)).toBe(2);
  });

  test("Static: a result with no live body and no refresh is fetched once for its incarnation", async () => {
    const rates = server();
    class Rate extends Frond.Node(
      {
        name: "Rate",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* rates.fetch;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const rate = runtime.handle(Rate);
    expect((await run(rate.read)).result).toBe(1);
    expect((await run(rate.read)).result).toBe(1);
    expect(rates.fetches()).toBe(1);
  });
});

describe("0.x Driver.Release, releaseResources, disposers and onRuntimeClose", () => {
  const sockets = () => {
    const log: Array<string> = [];
    class Socket extends Frond.Node(
      {
        name: "Socket",
        key: Frond.Key.structure<{ readonly room: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            log.push(`open ${ctx.key.room}`);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                log.push(`close ${ctx.key.room}`);
              })
            );
            return ctx.key.room;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    return { log, Socket };
  };

  test("a finalizer the acquire adds runs once when the instance is evicted", async () => {
    const { log, Socket } = sockets();
    await using runtime = await run(Testing.start());
    const lobby = runtime.handle(Socket, { room: "lobby" });
    await run(lobby.read);
    await run(lobby.evict);
    await run(runtime.awaitEvent((event) => event._tag === "CloseEnded"));
    expect(log).toEqual(["open lobby", "close lobby"]);
  });

  test("every instance's finalizers run when the runtime stops", async () => {
    const { log, Socket } = sockets();
    const runtime = await run(Testing.start());
    await run(runtime.handle(Socket, { room: "lobby" }).read);
    await run(runtime.handle(Socket, { room: "kitchen" }).read);
    await run(runtime.stop);
    expect([...log].sort()).toEqual(["close kitchen", "close lobby", "open kitchen", "open lobby"]);
  });
});

describe("0.x signal and nodeSignal abort signals", () => {
  test("an acquire's fetch sees its signal abort when the instance is evicted mid-flight", async () => {
    const signals: Array<AbortSignal> = [];
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.tryPromise({
              try: (signal) => {
                signals.push(signal);
                return new Promise<string>(() => undefined);
              },
              catch: () => new Refused(),
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const profile = runtime.handle(Profile);
    const reader = Effect.runFork(Effect.exit(profile.read));
    await run(runtime.awaitEvent((event) => event._tag === "AcquireStarted"));
    await run(turns);
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);
    await run(profile.evict);
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    const exit = await run(Fiber.join(reader));
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a call's fetch sees its signal abort when a latest call supersedes it", async () => {
    const signals: Array<AbortSignal> = [];
    class Search extends Frond.Node(
      {
        name: "Search",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ready");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          query: Frond.Operation(
            function* (_ctx, text: string) {
              return yield* Effect.tryPromise({
                try: (signal) => {
                  signals.push(signal);
                  return text === "first"
                    ? new Promise<string>(() => undefined)
                    : Promise.resolve(`results for ${text}`);
                },
                catch: () => new Refused(),
              });
            },
            { timeout: "unbounded", admission: "latest" }
          ),
        },
      }
    ) {}
    await using runtime = await run(Testing.start());
    const search = runtime.handle(Search);
    await run(search.read);
    const first = Effect.runFork(Effect.exit(search.operations.query("first")));
    await run(runtime.awaitEvent((event) => event._tag === "CallStarted"));
    await run(turns);
    expect(await run(search.operations.query("second"))).toBe("results for second");
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(Exit.isFailure(await run(Fiber.join(first)))).toBe(true);
  });
});

describe("0.x async authoring (wrapPromise, unwrapEffect, fromPromise)", () => {
  test("a promise goes in through Effect.tryPromise, and Frond.runEffect answers an Outcome", async () => {
    let online = true;
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.tryPromise({
              try: () => (online ? Promise.resolve("ann") : Promise.reject(new Error("offline"))),
              catch: () => new Refused(),
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const profile = runtime.handle(Profile);
    expect(await Frond.runEffect(Effect.map(profile.read, (node) => node.result))).toEqual({
      _tag: "Success",
      value: "ann",
    });
    await run(profile.evict);
    online = false;
    expect(await Frond.runEffect(profile.read)).toEqual({
      _tag: "Failure",
      error: new Refused(),
    });
  });

  test("0.x fromPromise(tag, run) is Frond.fromPromise: a rejection fails with the tag, which catchTag reads", async () => {
    let online = false;
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Frond.fromPromise("LoadProfile", () =>
              online ? Promise.resolve("ann") : Promise.reject(new Error("offline"))
            ).pipe(Effect.catchTag("LoadProfile", () => Effect.succeed("guest")));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const profile = runtime.handle(Profile);
    expect((await run(profile.read)).result).toBe("guest");
    await run(profile.evict);
    online = true;
    expect((await run(profile.read)).result).toBe("ann");
  });
});

describe("0.x command protocol and input ingestion", () => {
  test("the host publishes outside input on a channel, and a live body writes it into the result", async () => {
    const messages = Frond.Channel.define<string>("messages");
    class Inbox extends Frond.Node(
      {
        name: "Inbox",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ last: Box<string> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ last: Box.make(ctx.realm, "none") });
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          yield* Effect.forkScoped(
            Stream.runForEach(ctx.subscribe(messages), (message) =>
              Effect.sync(() => {
                ctx.update((_read, write) => {
                  write(ctx.result.last, message);
                });
              })
            )
          );
        }),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const value = (await run(runtime.handle(Inbox).read)).result;
    await run(runtime.awaitEvent((event) => event._tag === "LiveStarted"));
    await run(turns);
    runtime.publish(messages, "hello");
    await run(turns);
    expect(peek(runtime.realm, value.last)).toBe("hello");
  });
});

describe("0.x runTransition and createTransition", () => {
  /** A session and a cart a sign-out clears, in order. */
  const shop = (realm: Realm, log: Array<string>) => {
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ items: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ items: Box.make(realm, 2) });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          clear: Frond.Operation(
            function* (ctx) {
              log.push("clear cart");
              Realm.update(realm, (_read, write) => {
                write(ctx.result.items, 0);
              });
              return yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ann");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          revoke: Frond.Operation(
            function* (_ctx, refuse: boolean) {
              log.push("revoke");
              if (refuse) {
                return yield* Effect.fail(new Refused());
              }
              return yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    return { Cart, Session };
  };

  test("abort on a failed step: the steps run in order, a failure skips the rest, and recover runs", async () => {
    await using runtime = await run(Testing.start());
    const log: Array<string> = [];
    const { Cart, Session } = shop(runtime.realm, log);
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) =>
        Effect.gen(function* () {
          yield* current.handle(Session).operations.revoke(true);
          yield* current.handle(Cart).operations.clear();
          yield* current.handle(Session).evict;
          return "signed out";
        }),
      recover: () =>
        Effect.sync(() => {
          log.push("recover");
        }),
    });
    const outcome = await Frond.runEffect(runtime.workflow(SignOut));
    expect(outcome).toEqual({ _tag: "Failure", error: new Refused() });
    expect(log).toEqual(["revoke", "recover"]);
  });

  test("continue on a failed step: each step's exit is kept, and every step runs", async () => {
    await using runtime = await run(Testing.start());
    const log: Array<string> = [];
    const { Cart, Session } = shop(runtime.realm, log);
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) =>
        Effect.gen(function* () {
          const steps = [
            ["revoke", current.handle(Session).operations.revoke(true)],
            ["clear cart", current.handle(Cart).operations.clear()],
          ] as const;
          const failed: Array<string> = [];
          for (const [label, step] of steps) {
            if (Exit.isFailure(yield* Effect.exit(step))) {
              failed.push(label);
            }
          }
          return failed;
        }),
      recover: () => Effect.void,
    });
    expect(await Frond.runEffect(runtime.workflow(SignOut))).toEqual({
      _tag: "Success",
      value: ["revoke"],
    });
    expect(log).toEqual(["revoke", "clear cart"]);
  });

  test("single flight: a second start of a run in flight joins it", async () => {
    await using runtime = await run(Testing.start());
    const log: Array<string> = [];
    const { Cart } = shop(runtime.realm, log);
    let runs = 0;
    const ClearCart = Frond.Workflow.define({
      name: "ClearCart",
      program: (current) =>
        Effect.gen(function* () {
          runs += 1;
          yield* Effect.yieldNow;
          yield* current.handle(Cart).operations.clear();
          return runs;
        }),
      recover: () => Effect.void,
    });
    const [first, second] = await Promise.all([
      run(runtime.workflow(ClearCart)),
      run(runtime.workflow(ClearCart)),
    ]);
    expect([first, second]).toEqual([1, 1]);
    expect(log).toEqual(["clear cart"]);
  });
});

describe("0.x Driver.Live update(demand) and reportResultObserved (MarketRates, ChartSeries)", () => {
  test("a live body subscribes each symbol only while its box is observed, through Program.whileObserved", async () => {
    // The realtime feed: who is subscribed, and a push to every subscriber of a symbol.
    const subscribed = new Set<string>();
    const pushes = new Map<string, (price: number) => void>();
    class MarketRates extends Frond.Node(
      {
        name: "MarketRates",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ btc: Box<number>; eth: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({
              btc: Box.make(ctx.realm, 0),
              eth: Box.make(ctx.realm, 0),
            }));
          },
          { timeout: "unbounded" }
        ),
        // 0.x reported each field's demand to the runtime, which called `update(demand)`; here each
        // symbol's box is its own demand, and its subscription runs while something observes it.
        live: Frond.Live(function* (ctx) {
          for (const [symbol, price] of Object.entries(ctx.result)) {
            yield* Program.whileObserved(
              price,
              Effect.gen(function* () {
                yield* Effect.acquireRelease(
                  Effect.sync(() => {
                    subscribed.add(symbol);
                    pushes.set(symbol, (next) => {
                      ctx.update((_read, write) => {
                        write(price, next);
                      });
                    });
                  }),
                  () =>
                    Effect.sync(() => {
                      subscribed.delete(symbol);
                      pushes.delete(symbol);
                    })
                );
                return yield* Effect.never;
              })
            );
          }
        }),
      }
    ) {}
    await using runtime = await run(Testing.start());
    const rates = runtime.handle(MarketRates);
    const { result } = await run(rates.read);
    await run(turns);
    expect([...subscribed]).toEqual([]);

    // A chart shows BTC alone: only BTC is subscribed, and its pushes reach its box.
    const shown: Array<number> = [];
    const stopBtc = Realm.watch(
      runtime.realm,
      (read) => read(result.btc),
      (price) => {
        shown.push(price);
      }
    );
    await run(turns);
    expect([...subscribed]).toEqual(["btc"]);
    pushes.get("btc")?.(64_000);
    expect(peek(runtime.realm, result.btc)).toBe(64_000);
    expect(shown).toEqual([64_000]);

    // The chart switches to ETH: BTC unsubscribes as its last observer leaves.
    const stopEth = Realm.watch(
      runtime.realm,
      (read) => read(result.eth),
      () => undefined
    );
    stopBtc();
    await run(turns);
    expect([...subscribed]).toEqual(["eth"]);

    // An evict ends the live body with its incarnation, and every subscription with it.
    await run(rates.evict);
    await run(turns);
    expect([...subscribed]).toEqual([]);
    stopEth();
  });
});

describe("0.x late settlement after abort (WithdrawalFlowNode.submit)", () => {
  // A withdrawal goes to the server once. The user may leave the screen while it is in flight, and
  // the result must still land, since the money moved.
  const withdrawalOf = () => {
    const server = { amounts: [] as Array<number>, answer: Deferred.makeUnsafe<"confirmed">() };
    class Withdrawal extends Frond.Node(
      {
        name: "Withdrawal",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{
          attempt: Box<"idle" | "confirmed">;
          scope: Scope.Scope;
          settle: (answer: "confirmed") => void;
        }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            // The incarnation's scope: what an operation forks into it outlives the call.
            const scope = yield* Effect.scope;
            const attempt = Box.make<"idle" | "confirmed">(ctx.realm, "idle");
            return {
              attempt,
              scope,
              // A method on the result, so its write is the result's own, not the call's stage.
              settle: (answer: "confirmed") =>
                Realm.update(ctx.realm, (_read, write) => {
                  write(attempt, answer);
                }),
            };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          submit: Frond.Operation(
            function* (ctx, amount: number) {
              // The request and its settle run in the incarnation's scope, so a caller that leaves
              // interrupts only its wait: the withdrawal finishes and its result lands.
              const request = yield* Effect.forkIn(
                Effect.gen(function* () {
                  server.amounts.push(amount);
                  const answer = yield* Deferred.await(server.answer);
                  ctx.result.settle(answer);
                  return answer;
                }),
                ctx.result.scope
              );
              return yield* Fiber.join(request);
            },
            { admission: "reject", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    return { Withdrawal, server };
  };

  test("a submit forked into the incarnation's scope finishes after its caller leaves, and its result lands", async () => {
    const { Withdrawal, server } = withdrawalOf();
    await using runtime = await run(Testing.start());
    const withdrawal = runtime.handle(Withdrawal);
    const { result } = await run(withdrawal.read);
    // The screen that submitted is left while the request is in flight.
    const submitting = Effect.runFork(withdrawal.operations.submit(100));
    await run(turns);
    expect(server.amounts).toEqual([100]);
    await run(Fiber.interrupt(submitting));
    await run(Deferred.succeed(server.answer, "confirmed"));
    await run(turns);
    expect(peek(runtime.realm, result.attempt)).toBe("confirmed");
    // The user comes back: the lane is free, and the next submit runs.
    expect(Exit.isSuccess(await run(Effect.exit(withdrawal.operations.submit(50))))).toBe(true);
    expect(server.amounts).toEqual([100, 50]);
  });
});
