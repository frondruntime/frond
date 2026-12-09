import { describe, expect, test } from "bun:test";
import { type Computed, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { Frond } from "../../src/index";
import { readyResult } from "../readyResult";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/** The entry of the instance with ordinal `instance`, which the test expects to be there. */
const entryOf = (runtime: Frond.Runtime, instance: number): Frond.Inspected => {
  const entry = runtime.inspect().find((each) => each.instance === instance);
  if (entry === undefined) {
    throw new Error(`no entry for instance ${instance}`);
  }
  return entry;
};

class Transport extends Frond.Node(
  {
    name: "Transport",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ url: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ url: "ws://desk" });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ url: string }>(),
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ url: ctx.dependencies.transport.result.url });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Shop extends Frond.Node(
  {
    name: "Shop",
    key: Frond.Key.structure<{ readonly id: string }>(),
    result: Frond.Result.type<{ id: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ id: ctx.key.id });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

describe("runtime.inspect", () => {
  test("answers one entry per instance, in the order they were made, with each one's key", async () => {
    const { runtime, failures } = host();
    const given = { id: "a" };
    const handles: ReadonlyArray<Frond.Handle<unknown>> = [
      runtime.handle(Shop, given),
      runtime.handle(Transport),
      runtime.handle(Shop, { id: "b" }),
      // The same key again names the same instance and makes no entry.
      runtime.handle(Shop, { id: "a" }),
    ];
    // A handle makes no instance; its first read does.
    expect(runtime.inspect()).toEqual([]);
    for (const handle of handles) {
      await run(Effect.asVoid(handle.read));
    }

    const inspected = runtime.inspect();
    expect(inspected).toStrictEqual([
      {
        node: "Shop",
        instance: 1,
        identity: '{"id":"a"}',
        key: { id: "a" },
        incarnation: 1,
        state: "Ready",
        value: { id: "a" },
        params: undefined,
        refreshState: { _tag: "Settled" },
        busy: false,
        landedAt: expect.any(Number),
        validity: { _tag: "Current" },
        dependencies: [],
      },
      {
        node: "Transport",
        instance: 2,
        identity: "",
        key: undefined,
        incarnation: 1,
        state: "Ready",
        value: { url: "ws://desk" },
        params: undefined,
        refreshState: { _tag: "Settled" },
        busy: false,
        landedAt: expect.any(Number),
        validity: { _tag: "Current" },
        dependencies: [],
      },
      {
        node: "Shop",
        instance: 3,
        identity: '{"id":"b"}',
        key: { id: "b" },
        incarnation: 1,
        state: "Ready",
        value: { id: "b" },
        params: undefined,
        refreshState: { _tag: "Settled" },
        busy: false,
        landedAt: expect.any(Number),
        validity: { _tag: "Current" },
        dependencies: [],
      },
    ]);
    // The key is the instance's frozen copy, not the object the caller wrote.
    expect(inspected[0]?.key).not.toBe(given);
    expect(Object.isFrozen(inspected[0]?.key)).toBe(true);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reads each state as the handle does: Pending, Ready, Failed and Defect", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    class Slow extends Frond.Node(
      {
        name: "Slow",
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
    class Broken extends Frond.Node(
      {
        name: "Broken",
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
    class Dying extends Frond.Node(
      {
        name: "Dying",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die("desk defect");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const slow = runtime.handle(Slow);
    const reading = Effect.runFork(slow.read);
    await run(turns);
    expect(runtime.inspect()[0]).toMatchObject({ state: "Pending", incarnation: 1 });
    expect("value" in (runtime.inspect()[0] ?? {})).toBe(false);

    release(gate);
    await run(Fiber.join(reading));
    const ready = entryOf(runtime, 1);
    const state = readyResult(peek(realm, slow.state));
    expect(state._tag).toBe("Ready");
    expect(ready.state).toBe("Ready");
    expect(ready.state === "Ready" ? ready.value : undefined).toBe(
      state._tag === "Ready" ? state.value : undefined
    );
    expect(ready.state === "Ready" ? ready.value : undefined).toEqual({ seats: 4 });

    const broken = runtime.handle(Broken);
    expect(await errorOf(broken.read)).toEqual({ _tag: "Failed", failure: "no desk" });
    expect(entryOf(runtime, 2)).toMatchObject({ state: "Failed", failure: "no desk" });
    expect("defect" in entryOf(runtime, 2)).toBe(false);

    const dying = runtime.handle(Dying);
    expect(await errorOf(dying.read)).toEqual({ _tag: "Defect", defect: "desk defect" });
    expect(entryOf(runtime, 3)).toMatchObject({ state: "Defect", defect: "desk defect" });
    expect("failure" in entryOf(runtime, 3)).toBe(false);

    // An evict with no reader behind it destroys the instance, which leaves the inspection; the
    // next read makes the key's next instance, at the next ordinal.
    await run(slow.evict);
    await run(turns);
    expect(runtime.inspect().map((each) => each.instance)).toEqual([2, 3]);
    await run(slow.read);
    expect(entryOf(runtime, 4)).toMatchObject({ node: "Slow", state: "Ready", incarnation: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reads the params and the refresh state the handle reads, after a refresh", async () => {
    const { realm, runtime, failures } = host();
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
          function* (ctx) {
            if (ctx.params.page < 0) {
              return yield* Effect.fail("no such page" as const);
            }
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const orders = runtime.handle(Orders);
    await run(orders.read);
    expect(entryOf(runtime, 1).params).toBe(peek(realm, orders.params));
    await run(orders.refresh({ page: 2 }));
    const landed = entryOf(runtime, 1);
    expect(landed.params).toEqual({ page: 2 });
    expect(landed.params).toBe(peek(realm, orders.params));
    expect(landed.refreshState).toEqual({ _tag: "Settled" });

    expect(await errorOf(orders.refresh({ page: -1 }))).toEqual({
      _tag: "Failed",
      failure: "no such page",
    });
    const failed = entryOf(runtime, 1);
    expect(failed.refreshState).toEqual({ _tag: "Failed", failure: "no such page" });
    expect(failed.refreshState).toBe(peek(realm, orders.refreshState));
    expect(failed.params).toEqual({ page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reads busy and landedAt as the handle does, while the acquire runs and once it lands", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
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
    const reading = Effect.runFork(desk.read);
    await run(turns);
    const pending = entryOf(runtime, 1);
    expect(pending.busy).toBe(true);
    expect(pending.landedAt).toBeUndefined();
    release(gate);
    await run(Fiber.join(reading));
    const landed = entryOf(runtime, 1);
    expect(landed.busy).toBe(peek(realm, desk.busy));
    expect(landed.busy).toBe(false);
    expect(landed.landedAt).toBe(peek(realm, desk.landedAt));
    expect(typeof landed.landedAt).toBe("number");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("names the operation or the refresh whose body runs now, and nothing once it ended", async () => {
    const { runtime, failures } = host();
    const saving = open();
    const refreshing = open();
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ledger");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (_ctx, value: number) {
              yield* Deferred.await(saving);
              return value;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
        refresh: Frond.Refresh(
          function* () {
            yield* Deferred.await(refreshing);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    expect("call" in entryOf(runtime, 1)).toBe(false);

    const call = Effect.runFork(ledger.operations.save(1));
    await run(turns);
    expect(entryOf(runtime, 1)).toMatchObject({ call: "save", state: "Ready" });
    release(saving);
    expect(await run(Fiber.join(call))).toBe(1);
    expect("call" in entryOf(runtime, 1)).toBe(false);

    const refresh = Effect.runFork(ledger.refresh({ page: 2 }));
    await run(turns);
    expect(entryOf(runtime, 1)).toMatchObject({
      call: "refresh",
      refreshState: { _tag: "Running" },
    });
    release(refreshing);
    await run(Fiber.join(refresh));
    expect("call" in entryOf(runtime, 1)).toBe(false);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("says whether a live run is going only on a node that declares live", async () => {
    const { runtime, failures } = host();
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("feed");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.never;
        }),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    await run(runtime.handle(Transport).read);
    await run(turns);
    expect("live" in entryOf(runtime, 2)).toBe(false);
    expect(entryOf(runtime, 1).live).toBe(true);

    // The evict ends the run with the instance, which leaves the inspection.
    await run(feed.evict);
    await run(turns);
    expect(runtime.inspect().map((each) => each.instance)).toEqual([2]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("lists the dependencies the current incarnation is linked to, gone once it is evicted", async () => {
    const { runtime, failures } = host();
    const session = runtime.handle(Session);
    // Nothing read: no instance, and the declaration is not read either.
    expect(runtime.inspect()).toHaveLength(0);

    await run(session.read);
    expect(runtime.inspect().map((each) => [each.node, each.instance])).toEqual([
      ["Session", 1],
      ["Transport", 2],
    ]);
    expect(entryOf(runtime, 1).dependencies).toEqual([2]);
    expect(entryOf(runtime, 2).dependencies).toEqual([]);

    // The evict destroys the dependent; its dependency stays, linked to nothing.
    await run(session.evict);
    await run(turns);
    expect(runtime.inspect().map((each) => [each.node, each.instance])).toEqual([["Transport", 2]]);
    expect(entryOf(runtime, 2)).toMatchObject({ state: "Ready", dependencies: [] });

    await run(session.read);
    expect(entryOf(runtime, 3).dependencies).toEqual([2]);
    // An evict of the dependency ends its dependent's incarnation too, and destroys both.
    await run(runtime.handle(Transport).evict);
    await run(turns);
    expect(runtime.inspect()).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("runs no author code: the dependencies declaration is not evaluated", async () => {
    const { runtime, failures } = host();
    let declared = 0;
    class Counted extends Frond.Node(
      {
        name: "Counted",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => {
          declared += 1;
          return { transport: Frond.Dependency.on(Transport) };
        }),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("counted");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const counted = runtime.handle(Counted);
    runtime.inspect();
    expect(declared).toBe(0);
    await run(counted.read);
    const seen = declared;
    runtime.inspect();
    expect(declared).toBe(seen);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("names the node, instance and incarnation an event carries", async () => {
    const { runtime, failures } = host();
    const recording = Effect.runSync(
      Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
    );
    await run(runtime.handle(Transport).read);
    const shop = runtime.handle(Shop, { id: "a" });
    await run(shop.read);
    await run(shop.evict);
    await run(turns);
    await run(shop.read);
    await run(turns);
    const entry = entryOf(runtime, 3);
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));
    const started = events.filter((event) => event._tag === "AcquireStarted").at(-1);
    expect(started).toMatchObject({
      node: entry.node,
      instance: entry.instance,
      incarnation: entry.incarnation,
    });
    expect(entry).toMatchObject({ node: "Shop", instance: 3, incarnation: 1 });
    expect(failures).toEqual([]);
  });

  test("answers no entry once stop has begun", async () => {
    const { runtime, failures } = host();
    await run(runtime.handle(Session).read);
    expect(runtime.inspect()).toHaveLength(2);
    const stopping = Effect.runFork(runtime.stop);
    await run(Effect.yieldNow);
    expect(runtime.inspect()).toEqual([]);
    await run(Fiber.join(stopping));
    expect(runtime.inspect()).toEqual([]);
    expect(failures).toEqual([]);
  });
});
