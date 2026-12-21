import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { Testing } from "../../src/testing";
import { readyResult } from "../readyResult";
import { errorOf, host, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

class Shop extends Frond.Node(
  {
    name: "Shop",
    key: Frond.Key.structure<{ readonly id: string }>(),
    result: Frond.Result.type<{ id: string; page: Box<number> }>(),
    params: Frond.Params((key) => ({ page: 1, id: key.id })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({
          id: ctx.key.id,
          page: Box.make(ctx.realm, ctx.params.page),
        });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      name: Frond.Operation(
        function* (ctx) {
          return yield* Effect.succeed(`shop ${ctx.key.id}`);
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
    refresh: Frond.Refresh(
      function* (ctx) {
        ctx.update((_read, write) => {
          write(ctx.result.page, ctx.params.page);
        });
        yield* Effect.void;
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Basket extends Frond.Node(
  {
    name: "Basket",
    key: Frond.Key.structure<{ readonly id: string }>(),
    result: Frond.Result.type<{ shop: string }>(),
    dependencies: Frond.Dependencies((key) => ({
      shop: Frond.Dependency.on(Shop, { id: key.id }),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ shop: ctx.dependencies.shop.result.id });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Broken extends Frond.Node(
  {
    name: "Broken",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<never>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.fail("broken" as const);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Slow extends Frond.Node(
  {
    name: "Slow",
    key: Frond.Key.structure<{ readonly id: string }>(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        yield* Deferred.await(Deferred.makeUnsafe<void>());
        return ctx.key.id;
      },
      { timeout: "unbounded" }
    ),
  }
) {}

/** The instances `runtime.inspect` lists, each by its node, its key text and its incarnation. */
const listed = (runtime: Frond.Runtime) =>
  runtime.inspect().map(({ node, keyText, incarnation }) => ({ node, keyText, incarnation }));

const a = '{"id":"a"}';
const b = '{"id":"b"}';

describe("an evicted instance nobody waits on comes to rest", () => {
  test("its closed instance leaves inspect, and the next read acquires its key again", async () => {
    const { runtime, failures } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    const other = runtime.handle(Shop, { id: "b" });
    await run(shop.read);
    await run(other.read);
    await run(shop.evict);
    await run(turns);

    expect(listed(runtime)).toEqual([{ node: "Shop", keyText: b, incarnation: 2 }]);

    expect((await run(shop.read)).result.id).toBe("a");
    expect(listed(runtime)).toEqual([
      { node: "Shop", keyText: b, incarnation: 2 },
      { node: "Shop", keyText: a, incarnation: 4 },
    ]);
    expect(failures).toEqual([]);
  });

  test("a held handle reads Idle without making an instance", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);

    expect(readyResult(peek(realm, shop.state))).toEqual({ _tag: "Idle" });
    expect(peek(realm, shop.busy)).toBe(false);
    expect(peek(realm, shop.landedAt)).toBeUndefined();
    expect(peek(realm, shop.refreshState)).toEqual({ _tag: "Settled" });
    expect(peek(realm, shop.params)).toEqual({ page: 1, id: "a" });
    expect(listed(runtime)).toEqual([]);
  });

  test("the key answers the same handle while it is held, across a rest", async () => {
    const { runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);

    expect(runtime.handle(Shop, { id: "a" })).toBe(shop);
  });

  test("a held handle follows its key to the instance another use made", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    const basket = runtime.handle(Basket, { id: "a" });
    await run(basket.read);
    await run(shop.evict);
    await run(turns);
    // The dependent's acquire makes the key's next instance, and the held handle reads it.
    await run(basket.read);

    expect(readyResult(peek(realm, shop.state))._tag).toBe("Ready");
    expect(listed(runtime)).toEqual([
      { node: "Basket", keyText: a, incarnation: 5 },
      { node: "Shop", keyText: a, incarnation: 6 },
    ]);
  });

  test("an observed handle follows the key to its new instance, and observing makes none", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    const seen: Array<string> = [];
    const unwatch = Realm.watch(
      realm,
      (read) => read(shop.state)._tag,
      (tag) => {
        seen.push(tag);
      }
    );
    await run(shop.read);
    await run(shop.evict);
    await run(turns);
    expect(listed(runtime)).toEqual([]);

    await run(shop.read);
    unwatch();

    expect(seen).toEqual(["Pending", "Ready", "Idle", "Pending", "Ready"]);
    expect(peek(realm, shop.busy)).toBe(false);
    expect(peek(realm, shop.landedAt)).toBeNumber();
  });

  test("its params start again from its key's first params", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.refresh({ page: 3, id: "a" }));
    expect(peek(realm, shop.params)).toEqual({ page: 3, id: "a" });
    await run(shop.evict);
    await run(turns);

    expect(peek(realm, shop.params)).toEqual({ page: 1, id: "a" });
    const value = (await run(shop.read)).result;
    expect(peek(realm, value.page)).toBe(1);
  });

  test("a call and a refresh on a held handle reach the key's new instance", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);

    expect(await run(shop.operations.name())).toBe("shop a");
    await run(shop.refresh({ page: 2, id: "a" }));
    expect(peek(realm, shop.params)).toEqual({ page: 2, id: "a" });
    expect(listed(runtime)).toEqual([{ node: "Shop", keyText: a, incarnation: 3 }]);
  });

  test("an evict or a retry of a key at rest acquires nothing", async () => {
    const { runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);

    await run(shop.evict);
    await run(shop.retry);
    await run(turns);
    expect(listed(runtime)).toEqual([]);
  });

  test("an evict a read waits through keeps the instance, and the read acquires it again", async () => {
    const { runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    // The read is posted behind the evict, so it waits through the close.
    const [, value] = await run(Effect.all([shop.evict, shop.read], { concurrency: "unbounded" }));

    expect(value.result.id).toBe("a");
    expect(listed(runtime)).toEqual([{ node: "Shop", keyText: a, incarnation: 3 }]);
  });

  test("an evicted dependency takes its dependent, and both come back on the next read", async () => {
    const { runtime, failures } = host();
    const basket = runtime.handle(Basket, { id: "a" });
    const shop = runtime.handle(Shop, { id: "a" });
    expect((await run(basket.read)).result.shop).toBe("a");
    await run(shop.evict);
    await run(turns);
    expect(listed(runtime)).toEqual([]);

    expect((await run(basket.read)).result.shop).toBe("a");
    expect(listed(runtime)).toEqual([
      { node: "Basket", keyText: a, incarnation: 5 },
      { node: "Shop", keyText: a, incarnation: 6 },
    ]);
    expect(runtime.inspect().find((each) => each.node === "Basket")?.dependencies).toEqual([
      { node: "Shop", keyText: a },
    ]);
    expect(failures).toEqual([]);
  });

  test("a failed dependent whose close ended lists its dependency until it is evicted, which ends it once", async () => {
    const { runtime, failures } = host();
    const ended: Array<string> = [];
    const closed = Deferred.makeUnsafe<void>();
    Effect.runFork(
      Stream.runForEach(runtime.events, (event) =>
        Effect.sync(() => {
          if (event._tag === "IncarnationEnded") {
            ended.push(`${event.node} ${event.incarnation} ${event.reason}`);
          }
          if (
            event._tag === "CloseEnded" &&
            event.node === "Rejecting" &&
            event.incarnation === 1
          ) {
            Deferred.doneUnsafe(closed, Exit.void);
          }
        })
      )
    );
    class Rejecting extends Frond.Node(
      {
        name: "Rejecting",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
        dependencies: Frond.Dependencies(() => ({
          shop: Frond.Dependency.on(Shop, { id: "a" }),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("rejected" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const rejecting = runtime.handle(Rejecting);
    expect(Exit.isFailure(await run(Effect.exit(rejecting.read)))).toBe(true);
    await run(Deferred.await(closed));
    const dependenciesOf = () =>
      runtime.inspect().find((each) => each.node === "Rejecting")?.dependencies;
    // Its close has ended, and the failed incarnation has not: the inspection still lists the shop.
    expect(dependenciesOf()).toEqual([{ node: "Shop", keyText: a }]);
    expect(ended).toEqual([]);

    await run(rejecting.evict);
    await run(turns);
    expect(dependenciesOf()).toBeUndefined();
    expect(ended).toEqual(["Rejecting 1 Evicted"]);
    // The next acquire is a new incarnation, which fails and ends on its own.
    expect(Exit.isFailure(await run(Effect.exit(rejecting.read)))).toBe(true);
    await run(rejecting.retry);
    await run(turns);
    expect(ended.filter((each) => each.startsWith("Rejecting"))).toHaveLength(2);
    expect(failures).toEqual([]);
  });

  test("a failed instance stays until it is evicted, and each report names its own incarnation", async () => {
    const reported: Array<Frond.Report> = [];
    const scheduler = Effect.runSync(makeScheduler(() => undefined));
    const tested = Effect.runSync(
      makeRuntime({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        scheduler,
        reporters: [
          { name: "test", receive: (report) => Effect.sync(() => reported.push(report)) },
        ],
      })
    );
    const broken = tested.handle(Broken);
    expect(await errorOf(broken.read)).toMatchObject({ _tag: "Failed", failure: "broken" });
    await run(turns);
    expect(tested.inspect().map(({ node, state }) => ({ node, state }))).toEqual([
      { node: "Broken", state: "Failed" },
    ]);

    await run(broken.evict);
    await run(turns);
    expect(tested.inspect()).toEqual([]);
    expect(await errorOf(broken.read)).toMatchObject({ _tag: "Failed", failure: "broken" });
    await run(turns);
    const [first, second] = reported.map((report) => report.node?.incarnation);
    expect(reported).toHaveLength(2);
    expect(first).toBe(1);
    expect(second).toBeGreaterThan(1);
    await run(tested.stop);
  });

  test("a handle reads Idle and the key's first params after each rest", async () => {
    const { realm, runtime } = host();
    const held = runtime.handle(Shop, { id: "a" });
    await run(held.read);
    await run(held.evict);
    await run(turns);
    const now = runtime.handle(Shop, { id: "a" });
    expect(now).toBe(held);
    await run(held.read);
    await run(now.refresh({ page: 2, id: "a" }));
    await run(now.evict);
    await run(turns);

    expect(readyResult(peek(realm, now.state))).toEqual({ _tag: "Idle" });
    expect(peek(realm, now.params)).toEqual({ page: 1, id: "a" });
    expect(readyResult(peek(realm, held.state))).toEqual({ _tag: "Idle" });
    expect(peek(realm, held.params)).toEqual({ page: 1, id: "a" });
    expect(listed(runtime)).toEqual([]);
  });

  test("an evict after its only reader left brings to rest the instance the read made", async () => {
    const { runtime } = host();
    const slow = runtime.handle(Slow, { id: "a" });
    const reading = Effect.runFork(slow.read);
    await run(turns);
    await run(Fiber.interrupt(reading));
    await run(turns);
    expect(listed(runtime)).toEqual([{ node: "Slow", keyText: a, incarnation: 1 }]);

    await run(slow.evict);
    await run(turns);
    expect(listed(runtime)).toEqual([]);
  });

  test("a held handle answers Stopped once the runtime stops", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);
    await run(runtime.stop);

    expect(await errorOf(shop.read)).toEqual({ _tag: "Interrupted", reason: "Stopped" });
    expect(readyResult(peek(realm, shop.state))).toEqual({ _tag: "Idle" });
  });
});

describe("a request issued before its evicted instance comes to rest keeps it", () => {
  // A failed instance an evict empties at once: its first acquire fails while `down` holds.
  const failing = () => {
    const state = { down: true, ran: [] as Array<string> };
    class Log extends Frond.Node(
      {
        name: "Log",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<{ id: string; page: number }>(),
        params: Frond.Params(() => ({ page: 0 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            if (state.down) {
              return yield* Effect.fail("down" as const);
            }
            return { id: ctx.key.id, page: ctx.params.page };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          note: Frond.Operation(
            function* (_ctx, input: string) {
              state.ran.push(input);
              return yield* Effect.succeed(input);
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
    return { state, Log };
  };

  test("a queue operation issued first runs first, though a watcher issued the second", async () => {
    const { state, Log } = failing();
    const { realm, runtime, failures } = host();
    const log = runtime.handle(Log, { id: "a" });
    await run(Effect.exit(log.read));
    expect(peek(realm, log.state)._tag).toBe("Failed");
    state.down = false;
    let issued = false;
    const unwatch = Realm.watch(
      realm,
      (read) => read(log.state)._tag,
      (tag) => {
        if (tag === "Idle" && !issued) {
          issued = true;
          Effect.runFork(log.operations.note("second"));
        }
      }
    );
    Effect.runFork(log.evict);
    Effect.runFork(log.operations.note("first"));
    await run(turns);
    await run(turns);
    unwatch();

    expect(issued).toBe(true);
    expect(state.ran).toEqual(["first", "second"]);
    // Both ran on the evicted instance, acquired again.
    expect(listed(runtime)).toEqual([{ node: "Log", keyText: a, incarnation: 3 }]);
    expect(failures).toEqual([]);
  });

  test("the newer of two refreshes lands, though a watcher issued it", async () => {
    const { state, Log } = failing();
    const { realm, runtime, failures } = host();
    const log = runtime.handle(Log, { id: "a" });
    await run(Effect.exit(log.read));
    state.down = false;
    let issued = false;
    const unwatch = Realm.watch(
      realm,
      (read) => read(log.state)._tag,
      (tag) => {
        if (tag === "Idle" && !issued) {
          issued = true;
          Effect.runFork(log.refresh({ page: 2 }));
        }
      }
    );
    Effect.runFork(log.evict);
    Effect.runFork(log.refresh({ page: 1 }));
    await run(turns);
    await run(turns);
    unwatch();

    expect(issued).toBe(true);
    // The older refresh acquired with its params, and the newer one landed its own after it.
    expect(peek(realm, log.params)).toEqual({ page: 2 });
    expect(listed(runtime)).toEqual([{ node: "Log", keyText: a, incarnation: 3 }]);
    expect(failures).toEqual([]);
  });

  test("a read interrupted before its job leaves no evicted instance behind", async () => {
    const { Log } = failing();
    const { runtime, failures } = host();
    const log = runtime.handle(Log, { id: "a" });
    await run(Effect.exit(log.read));
    Effect.runFork(log.evict);
    const reading = Effect.runFork(log.read);
    reading.interruptUnsafe();
    await run(turns);

    expect(listed(runtime)).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("a read interrupted while the acquire it began runs keeps the instance acquiring", async () => {
    let down = true;
    class Hanging extends Frond.Node(
      {
        name: "Hanging",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            if (down) {
              return yield* Effect.fail("down" as const);
            }
            yield* Deferred.await(Deferred.makeUnsafe<void>());
            return ctx.key.id;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const { runtime, failures } = host();
    const hanging = runtime.handle(Hanging, { id: "a" });
    await run(Effect.exit(hanging.read));
    down = false;
    Effect.runFork(hanging.evict);
    const reading = Effect.runFork(hanging.read);
    await run(turns);
    expect(listed(runtime)).toEqual([{ node: "Hanging", keyText: a, incarnation: 3 }]);
    await run(Fiber.interrupt(reading));
    await run(turns);

    // The acquire is the node's: its reader leaving does not end it.
    expect(listed(runtime)).toEqual([{ node: "Hanging", keyText: a, incarnation: 3 }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a refresh with other params on a dependent its dependency failed acquires it again", async () => {
    let down = true;
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            if (down) {
              return yield* Effect.fail("down" as const);
            }
            return "up";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Page extends Frond.Node(
      {
        name: "Page",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
        dependencies: Frond.Dependencies(() => ({ source: Frond.Dependency.on(Source) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`${ctx.dependencies.source.result} ${ctx.params.page}`);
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
    const { realm, runtime, failures } = host();
    const page = runtime.handle(Page);
    await run(Effect.exit(page.read));
    expect(peek(realm, page.state)._tag).toBe("Failed");
    down = false;
    // The retry it starts restarts the dependency, whose cascade evicts the dependent; the
    // refresh is still on its key, so it acquires again with the refresh's params.
    await run(page.refresh({ page: 7 }));

    expect((await run(page.read)).result).toBe("up 7");
    expect(peek(realm, page.params)).toEqual({ page: 7 });
    // Both were acquired again, each once more; the list runs in the order each left rest.
    expect(listed(runtime)).toEqual([
      { node: "Source", keyText: "", incarnation: 6 },
      { node: "Page", keyText: "", incarnation: 5 },
    ]);
    expect(failures).toEqual([]);
  });

  test("a read issued with a retry from a failure watcher recovers the dependent from its first params", async () => {
    let down = true;
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            if (down) {
              return yield* Effect.fail("down" as const);
            }
            return "up";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Page extends Frond.Node(
      {
        name: "Page",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
        dependencies: Frond.Dependencies(() => ({ source: Frond.Dependency.on(Source) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(`${ctx.dependencies.source.result} ${ctx.params.page}`);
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
    const { realm, runtime, failures } = host();
    const page = runtime.handle(Page);
    const reads: Array<Promise<string>> = [];
    // A watcher that recovers the node as it fails: the retry's cascade returns the dependent to
    // rest, and the read issued with it waits for that, then acquires with the first params.
    const unwatch = Realm.watch(
      realm,
      (read) => read(page.state)._tag,
      (tag) => {
        if (tag === "Failed" && down) {
          down = false;
          Effect.runFork(page.retry);
          reads.push(run(Effect.map(page.read, (node) => node.result)));
        }
      }
    );
    try {
      await run(Effect.exit(page.refresh({ page: 7 })));
      expect(await Promise.all(reads)).toEqual(["up 1"]);
      expect(peek(realm, page.params)).toEqual({ page: 1 });
    } finally {
      unwatch();
      await run(runtime.stop);
    }
    expect(failures).toEqual([]);
  });
});

// Collects garbage until `done` holds, over a few turns, and answers whether it did.
const collected = async (done: () => boolean): Promise<boolean> => {
  for (let round = 0; round < 20 && !done(); round += 1) {
    await run(turns);
    await new Promise((resolve) => setTimeout(resolve, 1));
    Bun.gc(true);
  }
  return done();
};

describe("an evicted dependent under a dependency that stays", () => {
  test("is collected once its close ends, with no later read of the dependency", async () => {
    const { runtime, failures } = host();
    let finalized = 0;
    const registry = new FinalizationRegistry<number>(() => {
      finalized += 1;
    });
    class Account extends Frond.Node(
      {
        name: "Account",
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
    class Item extends Frond.Node(
      {
        name: "Item",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ account: Frond.Dependency.on(Account) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            // The key the acquire sees is the instance's frozen copy, held by nothing outside it.
            registry.register(ctx.key, ctx.key.id);
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const count = 200;
    for (let id = 0; id < count; id += 1) {
      await run(runtime.handle(Item, { id }).read);
    }
    for (let id = 0; id < count; id += 1) {
      await run(runtime.handle(Item, { id }).evict);
    }

    expect(await collected(() => finalized === count)).toBe(true);
    expect(listed(runtime)).toEqual([{ node: "Account", keyText: "", incarnation: 2 }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("the next instance of a key whose evicted call's close overran", () => {
  // A session whose `send` body releases only once `gate` opens, past the close time limit, and
  // whose acquire notes each incarnation's release.
  const sessionOf = (started: Deferred.Deferred<void>, gate: Deferred.Deferred<void>) => {
    const released: Array<number> = [];
    let acquired = 0;
    class Session extends Frond.Node(
      { name: "Session", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            acquired += 1;
            const mine = acquired;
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
              yield* Effect.addFinalizer(() => Deferred.await(gate));
              yield* Deferred.succeed(started, undefined);
              yield* Effect.never;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    return { Session, released };
  };

  for (const closing of ["an evict", "the stop", "an evict after a call of its own"] as const) {
    test(`closes on its own under ${closing}, and only the first close overruns`, () =>
      run(
        Effect.provide(
          Effect.gen(function* () {
            const started = yield* Deferred.make<void>();
            const gate = yield* Deferred.make<void>();
            const { Session, released } = sessionOf(started, gate);
            const runtime = yield* Testing.start({ closeTimeout: "1 second" });
            const session = runtime.handle(Session);
            const sending = yield* Effect.forkChild(Effect.flip(session.operations.send()));
            yield* Deferred.await(started);
            yield* session.evict;
            const reading = yield* Effect.forkChild(session.read, { startImmediately: true });
            yield* turns;
            yield* TestClock.adjust("1 second");
            expect(yield* Fiber.join(sending)).toEqual({ _tag: "Interrupted", reason: "Evicted" });
            expect((yield* Fiber.join(reading)).result).toBe(2);
            if (closing === "an evict after a call of its own") {
              yield* session.operations.ping();
            }
            yield* Effect.forkChild(closing === "the stop" ? runtime.stop : session.evict);
            yield* turns;
            yield* TestClock.adjust("1 second");
            yield* turns;
            // The first incarnation's close still waits on its call's body; the second's does not.
            const before = [...released];
            const overran = runtime.reported.map((report) => [
              report.work.kind,
              report.node?.incarnation,
            ]);
            yield* Deferred.succeed(gate, undefined);
            yield* turns;
            yield* Effect.exit(runtime.stop);
            expect(before).toEqual([2]);
            expect(overran).toEqual([["close", 1]]);
          }),
          TestClock.layer()
        )
      ));
  }
});

describe("params at stop", () => {
  test("a handle held across stop reads the key's first params", async () => {
    const { realm, runtime } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.refresh({ page: 2, id: "a" }));
    expect(peek(realm, shop.params)).toEqual({ page: 2, id: "a" });
    await run(runtime.stop);

    expect(peek(realm, shop.params)).toEqual({ page: 1, id: "a" });
  });

  test("a handle taken after stop reads the key's first params", async () => {
    const { realm, runtime } = host();
    const use = async () => {
      await run(runtime.handle(Shop, { id: "a" }).read);
      await run(runtime.handle(Shop, { id: "a" }).refresh({ page: 2, id: "a" }));
    };
    await use();
    await run(turns);
    // Nobody holds the first handle, so the runtime may have let it go.
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      Bun.gc(true);
    }
    await run(runtime.stop);

    expect(peek(realm, runtime.handle(Shop, { id: "a" }).params)).toEqual({ page: 1, id: "a" });
  });
});
