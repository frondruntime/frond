import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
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

/** The ordinals `runtime.inspect` lists, with each one's node and incarnation. */
const listed = (runtime: Frond.Runtime) =>
  runtime.inspect().map(({ node, instance, incarnation }) => ({ node, instance, incarnation }));

describe("an evicted instance nobody waits on is destroyed", () => {
  test("its closed instance leaves inspect, and the next read makes a new one at a new ordinal", async () => {
    const { runtime, failures } = host();
    const shop = runtime.handle(Shop, { id: "a" });
    const other = runtime.handle(Shop, { id: "b" });
    await run(shop.read);
    await run(other.read);
    await run(shop.evict);
    await run(turns);

    expect(listed(runtime)).toEqual([{ node: "Shop", instance: 2, incarnation: 1 }]);

    expect((await run(shop.read)).result.id).toBe("a");
    // Ordinals are never reused: the key's new instance is the third made.
    expect(listed(runtime)).toEqual([
      { node: "Shop", instance: 2, incarnation: 1 },
      { node: "Shop", instance: 3, incarnation: 1 },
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

  test("the key answers the same handle while it is held, across a destroy", async () => {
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
    expect(listed(runtime).map(({ node, instance }) => ({ node, instance }))).toEqual([
      { node: "Basket", instance: 3 },
      { node: "Shop", instance: 4 },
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
    expect(listed(runtime)).toEqual([{ node: "Shop", instance: 2, incarnation: 1 }]);
  });

  test("an evict or a retry of a destroyed key makes no instance", async () => {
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
    expect(listed(runtime)).toEqual([{ node: "Shop", instance: 1, incarnation: 2 }]);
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
    expect(listed(runtime).map(({ node, instance }) => ({ node, instance }))).toEqual([
      { node: "Basket", instance: 3 },
      { node: "Shop", instance: 4 },
    ]);
    expect(runtime.inspect().find((each) => each.node === "Basket")?.dependencies).toEqual([4]);
    expect(failures).toEqual([]);
  });

  test("a failed instance stays until it is evicted, and a report filed before keeps its ordinal", async () => {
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
    expect(tested.inspect().map(({ instance, state }) => ({ instance, state }))).toEqual([
      { instance: 1, state: "Failed" },
    ]);

    await run(broken.evict);
    await run(turns);
    expect(tested.inspect()).toEqual([]);
    expect(await errorOf(broken.read)).toMatchObject({ _tag: "Failed", failure: "broken" });
    await run(turns);
    expect(reported.map((report) => report.node?.instance)).toEqual([1, 2]);
    await run(tested.stop);
  });

  test("a handle the key no longer keeps reads Idle and the key's first params after the next destroy", async () => {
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

  test("an evict after a withdrawn read destroys the instance the read left Idle", async () => {
    const { runtime } = host();
    const slow = runtime.handle(Slow, { id: "a" });
    const reading = Effect.runFork(slow.read);
    await run(turns);
    await run(Fiber.interrupt(reading));
    await run(turns);
    expect(listed(runtime)).toEqual([{ node: "Slow", instance: 1, incarnation: 1 }]);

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

describe("a request issued before its evicted instance is destroyed keeps it", () => {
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
    expect(listed(runtime)).toEqual([{ node: "Log", instance: 1, incarnation: 2 }]);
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
    expect(listed(runtime)).toEqual([{ node: "Log", instance: 1, incarnation: 2 }]);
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

  test("a read interrupted while the acquire it began runs leaves no evicted instance behind", async () => {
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
    expect(listed(runtime)).toEqual([{ node: "Hanging", instance: 1, incarnation: 2 }]);
    await run(Fiber.interrupt(reading));
    await run(turns);

    expect(listed(runtime)).toEqual([]);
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
    // refresh still holds it, so it acquires there with the refresh's params.
    await run(page.refresh({ page: 7 }));

    expect((await run(page.read)).result).toBe("up 7");
    expect(peek(realm, page.params)).toEqual({ page: 7 });
    expect(listed(runtime)).toEqual([
      { node: "Page", instance: 1, incarnation: 2 },
      { node: "Source", instance: 2, incarnation: 2 },
    ]);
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
    expect(listed(runtime)).toEqual([{ node: "Account", instance: 2, incarnation: 1 }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a handle taken after stop", () => {
  test("reads the params of the instance the stopped runtime still holds", async () => {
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

    expect(peek(realm, runtime.handle(Shop, { id: "a" }).params)).toEqual({ page: 2, id: "a" });
  });
});
