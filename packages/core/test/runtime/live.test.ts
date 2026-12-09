import { describe, expect, test } from "bun:test";
import { Box, Program, Realm, RealmService } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Box<V>): V => Realm.untracked(realm, (read) => read(value));

interface Page {
  readonly page: number;
  readonly filter: string;
}

const label = (params: Page): string => `${params.filter}:${params.page}`;

/**
 * A price feed for a market, fetched for a page and a filter. Its acquire logs its close; its live
 * body logs its start and its end with the params it ran under, then waits on `gate` before it
 * writes the price, and returns, leaving its scope open. A refresh for the filter `broken` fails.
 */
const feedOf = (log: Array<string>, gate: Deferred.Deferred<void> = open()) =>
  class Feed extends Frond.Node(
    {
      name: "Feed",
      key: Frond.Key.structure<{ readonly market: string }>(),
      result: Frond.Result.type<{ price: Box<number> }>(),
      params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              log.push("acquire closed");
            })
          );
          return { price: Box.make(ctx.realm, 0) };
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          if (ctx.params.filter === "broken") {
            return yield* Effect.fail("broken" as const);
          }
        },
        { timeout: "unbounded" }
      ),
      live: Frond.Live(function* (ctx) {
        const params = label(ctx.params);
        log.push(`live ${params}`);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            log.push(`live ${params} closed`);
          })
        );
        yield* Deferred.await(gate);
        ctx.update((_read, write) => {
          write(ctx.result.price, 100);
        });
      }),
    }
  ) {};

describe("a node's live body", () => {
  test("starts once the acquire lands Ready and never delays the read", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const feed = runtime.handle(feedOf(log, gate), { market: "btc" });
    const { price } = (await run(feed.read)).result;
    await run(turns);
    expect(log).toEqual(["live all:1"]);
    expect(peek(realm, price)).toBe(0);
    release(gate);
    await run(turns);
    expect(peek(realm, price)).toBe(100);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("keeps its scope open after it returns, and closes it before the acquire's finalizers on evict", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    release(gate);
    const feed = runtime.handle(feedOf(log, gate), { market: "btc" });
    await run(feed.read);
    await run(turns);
    expect(log).toEqual(["live all:1"]);
    await run(feed.evict);
    await run(turns);
    expect(log).toEqual(["live all:1", "live all:1 closed", "acquire closed"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("ends with the runtime's stop, before the acquire's finalizers", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const feed = runtime.handle(feedOf(log), { market: "btc" });
    await run(feed.read);
    await run(turns);
    await run(runtime.stop);
    expect(log).toEqual(["live all:1", "live all:1 closed", "acquire closed"]);
    expect(failures).toEqual([]);
  });

  test("starts again in the next incarnation after an evict", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const feed = runtime.handle(feedOf(log), { market: "btc" });
    await run(feed.read);
    await run(turns);
    await run(feed.evict);
    await run(turns);
    await run(feed.read);
    await run(turns);
    expect(log).toEqual(["live all:1", "live all:1 closed", "acquire closed", "live all:1"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("restarts with the new params when a refresh lands other params, and only then", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const feed = runtime.handle(feedOf(log), { market: "btc" });
    await run(feed.read);
    await run(turns);
    await run(feed.refresh({ page: 1, filter: "all" }));
    await run(turns);
    expect(log).toEqual(["live all:1"]);
    await run(feed.refresh({ page: 2, filter: "all" }));
    await run(turns);
    expect(log).toEqual(["live all:1", "live all:1 closed", "live all:2"]);
    await run(Effect.exit(feed.refresh({ page: 3, filter: "broken" })));
    await run(turns);
    expect(log).toEqual(["live all:1", "live all:1 closed", "live all:2"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reports a defect to the scheduler, closes its scope, and leaves the node Ready", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const defect = new Error("feed lost");
    const Ticker = class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ price: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({ price: Box.make(ctx.realm, 1) }));
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              log.push("live closed");
            })
          );
          yield* Effect.die(defect);
        }),
      }
    ) {};
    const ticker = runtime.handle(Ticker);
    await run(ticker.read);
    await run(turns);
    expect(failures).toEqual([defect]);
    expect(log).toEqual(["live closed"]);
    const { price } = (await run(ticker.read)).result;
    expect(peek(realm, price)).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([defect]);
    expect(log).toEqual(["live closed"]);
  });

  test("reports a finalizer that dies as its body's defect closes its scope", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const defect = new Error("feed lost");
    const broken = new Error("socket close failed");
    const Ticker = class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ price: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({ price: Box.make(ctx.realm, 1) }));
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              log.push("live closed");
            })
          );
          yield* Effect.addFinalizer(() => Effect.die(broken));
          yield* Effect.die(defect);
        }),
      }
    ) {};
    const ticker = runtime.handle(Ticker);
    await run(ticker.read);
    await run(turns);
    expect(failures).toEqual([defect, broken]);
    expect(log).toEqual(["live closed"]);
    await run(runtime.stop);
    expect(failures).toEqual([defect, broken]);
  });

  test("reports a finalizer that dies after a stop lands while its failed body's scope closes", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const defect = new Error("feed lost");
    const broken = new Error("socket close failed");
    const gate = open();
    const Ticker = class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ price: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({ price: Box.make(ctx.realm, 1) }));
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              log.push("subscription closed");
            })
          );
          yield* Effect.addFinalizer(() =>
            Effect.andThen(
              Deferred.await(gate),
              Effect.andThen(
                Effect.sync(() => {
                  log.push("socket closing");
                }),
                Effect.die(broken)
              )
            )
          );
          yield* Effect.die(defect);
        }),
      }
    ) {};
    const ticker = runtime.handle(Ticker);
    await run(ticker.read);
    await run(turns);
    expect(failures).toEqual([defect]);
    expect(log).toEqual([]);
    const stopping = Effect.runFork(runtime.stop);
    await run(turns);
    release(gate);
    await run(Fiber.join(stopping));
    expect(log).toEqual(["socket closing", "subscription closed"]);
    expect(failures).toEqual([defect, broken]);
  });

  describe("reports a cleanup that dies when the body is interrupted, once", () => {
    const tickerOf = (defect: Error) =>
      class Ticker extends Frond.Node(
        {
          name: "Ticker",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<{ price: Box<number> }>(),
          params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
        },
        {
          acquire: Frond.Acquire(
            function* (ctx) {
              return yield* Effect.sync(() => ({ price: Box.make(ctx.realm, 1) }));
            },
            { timeout: "unbounded" }
          ),
          refresh: Frond.Refresh(
            function* () {
              yield* Effect.void;
            },
            { timeout: "unbounded" }
          ),
          live: Frond.Live(function* () {
            yield* Effect.ensuring(Effect.never, Effect.die(defect));
          }),
        }
      ) {};

    test("on the runtime's stop", async () => {
      const { runtime, failures } = host();
      const defect = new Error("socket close failed");
      await run(runtime.handle(tickerOf(defect)).read);
      await run(turns);
      await run(runtime.stop);
      expect(failures).toEqual([defect]);
    });

    test("on an evict", async () => {
      const { runtime, failures } = host();
      const defect = new Error("socket close failed");
      const ticker = runtime.handle(tickerOf(defect));
      await run(ticker.read);
      await run(turns);
      await run(ticker.evict);
      await run(turns);
      expect(failures).toEqual([defect]);
      await run(runtime.stop);
      expect(failures).toEqual([defect]);
    });

    test("on a refresh that restarts it", async () => {
      const { runtime, failures } = host();
      const defect = new Error("socket close failed");
      const ticker = runtime.handle(tickerOf(defect));
      await run(ticker.read);
      await run(turns);
      await run(ticker.refresh({ page: 2, filter: "all" }));
      await run(turns);
      expect(failures).toEqual([defect]);
      await run(runtime.stop);
      expect(failures).toEqual([defect, defect]);
    });
  });

  test("runs one feed per pair while that pair's box is observed", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const Rates = class Rates extends Frond.Node(
      {
        name: "Rates",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ rates: { btc: Box<number>; eth: Box<number> } }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({
              rates: { btc: Box.make(ctx.realm, 0), eth: Box.make(ctx.realm, 0) },
            }));
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          for (const [pair, rate] of Object.entries(ctx.result.rates)) {
            yield* Program.whileObserved(
              rate,
              Effect.gen(function* () {
                log.push(`feed ${pair}`);
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    log.push(`feed ${pair} closed`);
                  })
                );
                return yield* Effect.never;
              })
            );
          }
        }),
      }
    ) {};
    const rates = runtime.handle(Rates);
    const { rates: boxes } = (await run(rates.read)).result;
    await run(turns);
    expect(log).toEqual([]);
    const stopWatching = Realm.watch(
      realm,
      (read) => read(boxes.btc),
      () => undefined
    );
    await run(turns);
    expect(log).toEqual(["feed btc"]);
    stopWatching();
    await run(turns);
    expect(log).toEqual(["feed btc", "feed btc closed"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("runs with the runtime's realm as RealmService", async () => {
    const { realm, runtime, failures } = host();
    const Mirror = class Mirror extends Frond.Node(
      {
        name: "Mirror",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ source: Box<number>; mirror: Box<number> }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.sync(() => ({
              source: Box.make(ctx.realm, 0),
              mirror: Box.make(ctx.realm, 0),
            }));
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          const realm = yield* RealmService;
          yield* Program.watchScoped(
            realm,
            (read) => read(ctx.result.source),
            (value) =>
              Effect.sync(() => {
                ctx.update((_read, write) => {
                  write(ctx.result.mirror, value);
                });
              })
          );
        }),
      }
    ) {};
    const mirror = runtime.handle(Mirror);
    const { source, mirror: copy } = (await run(mirror.read)).result;
    await run(turns);
    Realm.update(realm, (_read, write) => {
      write(source, 7);
    });
    await run(turns);
    expect(peek(realm, copy)).toBe(7);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});
