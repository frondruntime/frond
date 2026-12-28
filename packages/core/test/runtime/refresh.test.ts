import { describe, expect, spyOn, test } from "bun:test";
import { Atom, Box, Computed, Model, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, Schema } from "effect";
import { Frond } from "../../src/index";
import { readyResult } from "../readyResult";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

interface Page {
  readonly page: number;
  readonly filter: string;
}

const label = (params: Page): string => `${params.filter}:${params.page}`;

/**
 * Orders at a shop, fetched for a page and a filter. Each acquire and each refresh body logs the
 * params it runs with, then waits on the next gate in `gates`, if any. A refresh for the filter
 * `broken` fails.
 */
const ordersOf = (log: Array<string>, gates: Array<Deferred.Deferred<void>> = []) => {
  const hold = Effect.suspend(() => {
    const gate = gates.shift();
    return gate === undefined ? Effect.void : Deferred.await(gate);
  });
  return class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<{ items: Box<string> }>(),
      params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          log.push(`acquire ${label(ctx.params)}`);
          yield* hold;
          return { items: Box.make(ctx.realm, label(ctx.params)) };
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          log.push(`refresh ${label(ctx.params)}`);
          yield* hold;
          if (ctx.params.filter === "broken") {
            return yield* Effect.fail("broken" as const);
          }
          ctx.update((_read, write) => {
            write(ctx.result.items, label(ctx.params));
          });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};
};

test("a refresh that ignores validity allocates no observables", async () => {
  const { runtime, failures } = host();
  const orders = runtime.handle(ordersOf([]), { shopId: "a" });
  await run(orders.read);
  const box = spyOn(Box, "make");
  const atom = spyOn(Atom, "make");
  const computed = spyOn(Computed, "make");
  try {
    await run(orders.refresh());
    expect(box).not.toHaveBeenCalled();
    expect(atom).not.toHaveBeenCalled();
    expect(computed).not.toHaveBeenCalled();
  } finally {
    computed.mockRestore();
    atom.mockRestore();
    box.mockRestore();
    await run(runtime.stop);
  }
  expect(failures).toEqual([]);
});

describe("what a refresh body adds to its scope", () => {
  test("is released when the refresh settles", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.acquireRelease(
              Effect.sync(() => log.push("held")),
              () => Effect.sync(() => log.push("released"))
            );
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const orders = runtime.handle(Orders);
    await run(orders.read);
    await run(orders.refresh({ page: 2, filter: "all" }));
    expect(log).toEqual(["held", "released"]);
    await run(runtime.stop);
    expect(log).toEqual(["held", "released"]);
    expect(failures).toEqual([]);
  });
});

describe("a refresh on a node with no incarnation", () => {
  test("is its acquire with the params it was handed: one fetch, and the body does not run", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });

    await run(orders.refresh({ page: 2, filter: "all" }));
    expect(log).toEqual(["acquire all:2"]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 2 });
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Settled" });
    const { items } = (await run(orders.read)).result;
    expect(Realm.untracked(realm, (read) => read(items))).toBe("all:2");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("while the acquire runs, one aimed at its params joins it as a reader", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const orders = runtime.handle(ordersOf(log, [gate]), { shopId: "a" });
    const reading = Effect.runFork(orders.read);
    await run(turns);
    const bare = Effect.runFork(orders.refresh());
    const same = Effect.runFork(orders.refresh({ page: 1, filter: "all" }));
    await run(turns);
    release(gate);
    await run(Fiber.join(bare));
    await run(Fiber.join(same));
    await run(Fiber.join(reading));
    expect(log).toEqual(["acquire all:1"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("while the acquire runs, one aimed elsewhere runs its body once the node is Ready", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const orders = runtime.handle(ordersOf(log, [gate]), { shopId: "a" });
    const reading = Effect.runFork(orders.read);
    await run(turns);
    const moving = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    await run(turns);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Running" });
    release(gate);
    await run(Fiber.join(moving));
    await run(Fiber.join(reading));
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("on a node whose close still runs waits for the close, then acquires with its params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const closing = open();
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            log.push(`acquire ${label(ctx.params)}`);
            yield* Effect.addFinalizer(() => Deferred.await(closing));
            return label(ctx.params);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            log.push(`refresh ${label(ctx.params)}`);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const slow = runtime.handle(Slow);
    await run(slow.read);
    await run(slow.evict);
    const moving = Effect.runFork(slow.refresh({ page: 3, filter: "all" }));
    await run(turns);
    expect(peek(realm, slow.params)).toEqual({ filter: "all", page: 3 });
    release(closing);
    await run(Fiber.join(moving));
    expect((await run(slow.read)).result).toBe("all:3");
    expect(log).toEqual(["acquire all:1", "acquire all:3"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("on a node whose close still runs, behind a read and a call issued before it, waits its turn in the lane", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const closing = open();
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            log.push(`acquire ${label(ctx.params)}`);
            if (log.length === 1) {
              yield* Effect.addFinalizer(() => Deferred.await(closing));
            }
            return label(ctx.params);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          note: Frond.Operation(
            function* (ctx) {
              log.push(`note ${label(ctx.params)}`);
              yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
        refresh: Frond.Refresh(
          function* (ctx) {
            log.push(`refresh ${label(ctx.params)}`);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const slow = runtime.handle(Slow);
    await run(slow.read);
    await run(slow.evict);
    const reading = Effect.runFork(slow.read);
    const noting = Effect.runFork(slow.operations.note());
    const moving = Effect.runFork(slow.refresh({ page: 3, filter: "all" }));
    await run(turns);
    // The read and the call were issued under page 1, so the refresh's params wait behind them.
    expect(peek(realm, slow.params)).toEqual({ filter: "all", page: 1 });
    release(closing);
    expect((await run(Fiber.join(reading))).result).toBe("all:1");
    await run(Fiber.join(noting));
    await run(Fiber.join(moving));
    expect(log).toEqual(["acquire all:1", "acquire all:1", "note all:1", "refresh all:3"]);
    expect(peek(realm, slow.params)).toEqual({ filter: "all", page: 3 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  /** A node whose first acquire's close waits on `closing`; each acquire and refresh logs its params. */
  const closingOf = (log: Array<string>, closing: Deferred.Deferred<void>) =>
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            log.push(`acquire ${label(ctx.params)}`);
            if (log.length === 1) {
              yield* Effect.addFinalizer(() => Deferred.await(closing));
            }
            return label(ctx.params);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            log.push(`refresh ${label(ctx.params)}`);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {};

  test("on a node whose close still runs, two aimed at the same params fetch once, in its acquire", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const closing = open();
    const slow = runtime.handle(closingOf(log, closing));
    await run(slow.read);
    await run(slow.evict);
    const first = Effect.runFork(slow.refresh({ page: 3, filter: "all" }));
    const second = Effect.runFork(slow.refresh({ page: 3, filter: "all" }));
    await run(turns);
    release(closing);
    await run(Fiber.join(first));
    await run(Fiber.join(second));
    await run(turns);
    expect(peek(realm, slow.params)).toEqual({ filter: "all", page: 3 });
    expect(log).toEqual(["acquire all:1", "acquire all:3"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("on a node whose close still runs, one handed no params behind a read shares the read's acquire", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const closing = open();
    const slow = runtime.handle(closingOf(log, closing));
    await run(slow.read);
    await run(slow.evict);
    const reading = Effect.runFork(slow.read);
    const again = Effect.runFork(slow.refresh());
    await run(turns);
    release(closing);
    await run(Fiber.join(reading));
    await run(Fiber.join(again));
    await run(turns);
    expect(log).toEqual(["acquire all:1", "acquire all:1"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  // The params a refresh aims at are written as soon as it meets a node with no incarnation, since
  // they are what that node's next acquire fetches with; how that acquire ends does not undo them.
  test("keeps its params when the acquire it started fails", async () => {
    const { realm, runtime, failures } = host();
    class Fragile extends Frond.Node(
      {
        name: "Fragile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            if (ctx.params.page === 2) {
              return yield* Effect.fail("unavailable" as const);
            }
            return label(ctx.params);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
      }
    ) {}
    const fragile = runtime.handle(Fragile);
    expect(await errorOf(fragile.refresh({ page: 2, filter: "all" }))).toEqual({
      _tag: "Failed",
      failure: "unavailable",
    });
    expect(readyResult(peek(realm, fragile.state))._tag).toBe("Failed");
    expect(peek(realm, fragile.params)).toEqual({ filter: "all", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("interrupted while its acquire runs leaves the acquire running with its params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const orders = runtime.handle(ordersOf(log, [gate]), { shopId: "a" });
    const fiber = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    await run(turns);
    await run(Fiber.interrupt(fiber));
    await run(turns);
    // The acquire is the node's: its caller leaving does not end it.
    expect(readyResult(peek(realm, orders.state))._tag).toBe("Pending");
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 2 });
    release(gate);
    expect(peek(realm, (await run(orders.read)).result.items)).toBe("all:2");
    expect(log).toEqual(["acquire all:2"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("evicted while its acquire runs answers Evicted and leaves its key's first params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const orders = runtime.handle(ordersOf(log, [gate]), { shopId: "a" });
    const refreshing = Effect.runFork(Effect.flip(orders.refresh({ page: 2, filter: "all" })));
    await run(turns);
    await run(orders.evict);
    expect(await run(Fiber.join(refreshing))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    await run(orders.read);
    expect(log).toEqual(["acquire all:2", "acquire all:1"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a refresh on a Ready node", () => {
  test("runs its body with the params it was handed as ctx.params, and lands them when it succeeds", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    const { items } = (await run(orders.read)).result;
    const seen: Array<string> = [];
    const stopWatching = Realm.watch(
      realm,
      (read) => `${label(read(orders.params))} ${read(orders.refreshState)._tag} ${read(items)}`,
      (value) => {
        seen.push(value);
      }
    );
    await run(orders.refresh({ page: 2, filter: "all" }));
    stopWatching();
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
    // The body's write is held until it succeeds, then lands with the params and `Settled`.
    expect(seen).toEqual(["all:1 Running all:1", "all:2 Settled all:2"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("one aimed at the target in flight joins it; one aimed elsewhere supersedes it", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates = [open(), open()];
    const held: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, held), { shopId: "a" });
    await run(orders.read);
    held.push(...gates);
    const first = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    await run(turns);
    const joined = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    await run(turns);
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
    const superseding = Effect.runFork(orders.refresh({ page: 3, filter: "all" }));
    expect(await errorOf(Fiber.join(first))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    expect(await errorOf(Fiber.join(joined))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    await run(turns);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    release(gates[1] as Deferred.Deferred<void>);
    await run(Fiber.join(superseding));
    expect(log).toEqual(["acquire all:1", "refresh all:2", "refresh all:3"]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 3 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("one handed no params aims at the target in flight, so it joins it", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    const held: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, held), { shopId: "a" });
    await run(orders.read);
    held.push(gate);
    const first = Effect.runFork(orders.refresh({ page: 2, filter: "open" }));
    await run(turns);
    const again = Effect.runFork(orders.refresh());
    await run(turns);
    release(gate);
    await run(Fiber.join(first));
    await run(Fiber.join(again));
    expect(log).toEqual(["acquire all:1", "refresh open:2"]);
    expect(peek(realm, orders.params)).toEqual({ filter: "open", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("one every caller left runs to its end and lands its params", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    class Stock extends Frond.Node(
      {
        name: "Stock",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ items: Box<number> }>(),
        params: Frond.Params((): { readonly page: number } => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ items: Box.make(ctx.realm, ctx.params.page) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.uninterruptible(Deferred.await(gate));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const stock = runtime.handle(Stock);
    await run(stock.read);
    const left = Effect.runFork(stock.refresh({ page: 2 }));
    await run(turns);
    expect(peek(realm, stock.refreshState)).toEqual({ _tag: "Running" });
    await run(Fiber.interrupt(left));
    await run(turns);
    // The refresh is the node's: its caller leaving does not end it.
    expect(peek(realm, stock.refreshState)).toEqual({ _tag: "Running" });
    release(gate);
    await run(turns);
    expect(peek(realm, stock.refreshState)).toEqual({ _tag: "Settled" });
    expect(peek(realm, stock.params)).toEqual({ page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a failed body answers its failure, keeps the params, and leaves Failed until a landing", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    await run(orders.read);
    expect(await errorOf(orders.refresh({ page: 1, filter: "broken" }))).toEqual({
      _tag: "Failed",
      failure: "broken",
    });
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Failed", failure: "broken" });
    expect(readyResult(peek(realm, orders.state))._tag).toBe("Ready");
    await run(orders.refresh({ page: 2, filter: "all" }));
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Settled" });
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a failed refresh's state is Settled again once its incarnation ends", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    await run(orders.read);
    await errorOf(orders.refresh({ page: 1, filter: "broken" }));
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Failed", failure: "broken" });
    await run(orders.evict);
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Settled" });
    await run(orders.read);
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Settled" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an evict ends a running body: it answers Evicted, and nothing lands", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const gated = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(gated.read);
    gates.push(open());
    const moving = Effect.runFork(gated.refresh({ page: 2, filter: "all" }));
    await run(turns);
    await run(gated.evict);
    expect(await errorOf(Fiber.join(moving))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(peek(realm, gated.params)).toEqual({ filter: "all", page: 1 });
    expect(peek(realm, gated.refreshState)).toEqual({ _tag: "Settled" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

/**
 * Stock at a shop, fetched for a page and a filter. Each refresh body writes the label of the params
 * it aims at to `items` first, then waits on the next gate in `gates`, if any. A refresh for the
 * filter `broken` fails once it has written.
 */
const stockOf = (gates: Array<Deferred.Deferred<void>> = []) =>
  class Stock extends Frond.Node(
    {
      name: "Stock",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ items: Box<string> }>(),
      params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ items: Box.make(ctx.realm, label(ctx.params)) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          ctx.update((_read, write) => {
            write(ctx.result.items, label(ctx.params));
          });
          const gate = gates.shift();
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          if (ctx.params.filter === "broken") {
            return yield* Effect.fail("broken" as const);
          }
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

describe("a refresh body's writes", () => {
  test("are held back while the body runs, and land as it succeeds", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const stock = runtime.handle(stockOf([gate]));
    const { items } = (await run(stock.read)).result;
    const moving = Effect.runFork(stock.refresh({ page: 2, filter: "all" }));
    await run(turns);
    expect(peek(realm, items)).toBe("all:1");
    release(gate);
    await run(Fiber.join(moving));
    expect(peek(realm, items)).toBe("all:2");
    expect(peek(realm, stock.params)).toEqual({ filter: "all", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing when the body fails after writing", async () => {
    const { realm, runtime, failures } = host();
    const stock = runtime.handle(stockOf());
    const { items } = (await run(stock.read)).result;
    expect(await errorOf(stock.refresh({ page: 2, filter: "broken" }))).toEqual({
      _tag: "Failed",
      failure: "broken",
    });
    expect(peek(realm, items)).toBe("all:1");
    expect(peek(realm, stock.params)).toEqual({ filter: "all", page: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing from a superseded body, and the superseding body lands its own", async () => {
    const { realm, runtime, failures } = host();
    const gates: Array<Deferred.Deferred<void>> = [];
    const stock = runtime.handle(stockOf(gates));
    const { items } = (await run(stock.read)).result;
    const [first, second] = [open(), open()];
    gates.push(first, second);
    const superseded = Effect.runFork(stock.refresh({ page: 2, filter: "all" }));
    await run(turns);
    const superseding = Effect.runFork(stock.refresh({ page: 3, filter: "all" }));
    expect(await errorOf(Fiber.join(superseded))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    release(first);
    await run(turns);
    expect(peek(realm, items)).toBe("all:1");
    release(second);
    await run(Fiber.join(superseding));
    expect(peek(realm, items)).toBe("all:3");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing when an evict ends the body", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const stock = runtime.handle(stockOf([gate]));
    const { items } = (await run(stock.read)).result;
    const moving = Effect.runFork(stock.refresh({ page: 2, filter: "all" }));
    await run(turns);
    await run(stock.evict);
    expect(await errorOf(Fiber.join(moving))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(peek(realm, items)).toBe("all:1");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("that throw as they land end the refresh in that defect, and nothing lands", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number>; locked: Box<boolean> }>(),
        params: Frond.Params((): { readonly page: number } => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({
              count: Box.make(ctx.realm, 0),
              locked: Box.make(ctx.realm, false),
            });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            // The write comes first, so a replay that throws has already written.
            ctx.update((read, write) => {
              write(ctx.result.count, read(ctx.result.count) + 1);
              if (read(ctx.result.locked)) {
                throw new Error("locked");
              }
            });
            yield* Deferred.await(gate);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const cart = runtime.handle(Cart);
    const { count, locked } = (await run(cart.read)).result;
    const moving = Effect.runFork(cart.refresh({ page: 2 }));
    await run(turns);
    Realm.update(realm, (_read, write) => {
      write(locked, true);
    });
    release(gate);
    const error = await errorOf(Fiber.join(moving));
    expect(error._tag).toBe("Defect");
    expect(Frond.Report.from(error)).toBeDefined();
    expect(peek(realm, count)).toBe(0);
    expect(peek(realm, cart.params)).toEqual({ page: 1 });
    expect(peek(realm, cart.refreshState)._tag).toBe("Defect");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing when the body is interrupted after writing, and the next refresh lands", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const stock = runtime.handle(stockOf([gate]));
    const { items } = (await run(stock.read)).result;
    const left = Effect.runFork(stock.refresh({ page: 2, filter: "all" }));
    await run(turns);
    await run(Fiber.interrupt(left));
    await run(turns);
    expect(peek(realm, items)).toBe("all:1");
    await run(stock.refresh({ page: 3, filter: "all" }));
    expect(peek(realm, items)).toBe("all:3");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("an evict", () => {
  test("sets the refresh state back to Settled, and the key's next instance starts from its first params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    await run(orders.refresh({ page: 2, filter: "all" }));
    await errorOf(orders.refresh({ page: 2, filter: "broken" }));
    expect(peek(realm, orders.refreshState)._tag).toBe("Failed");
    await run(orders.evict);
    expect(peek(realm, orders.refreshState)).toEqual({ _tag: "Settled" });
    await run(turns);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    await run(orders.read);
    expect(log).toEqual(["acquire all:2", "refresh broken:2", "acquire all:1"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a refresh on a Failed node", () => {
  test("with new params acquires again with them, and a read after it gets the value", async () => {
    const { realm, runtime, failures } = host();
    const acquired: Array<number> = [];
    let bodies = 0;
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired.push(ctx.params.page);
            if (ctx.params.page === 1) {
              return yield* Effect.fail("no orders" as const);
            }
            return yield* Effect.succeed(`page ${ctx.params.page}`);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            bodies += 1;
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const broken = runtime.handle(Broken);
    await errorOf(broken.read);
    await run(broken.refresh({ page: 2 }));

    expect(acquired).toEqual([1, 2]);
    expect(bodies).toBe(0);
    expect(peek(realm, broken.params)).toEqual({ page: 2 });
    expect((await run(broken.read)).result).toBe("page 2");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("with new params, on a node that failed with DependencyFailed, retries as a retry does", async () => {
    const { runtime, failures } = host();
    let transportAttempts = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            transportAttempts += 1;
            if (transportAttempts === 1) {
              return yield* Effect.fail("offline" as const);
            }
            return yield* Effect.succeed("ws://desk");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(
              `page ${ctx.params.page} over ${ctx.dependencies.transport.result}`
            );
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
    const orders = runtime.handle(Orders);
    await errorOf(orders.read);
    await run(orders.refresh({ page: 2 }));

    expect((await run(orders.read)).result).toBe("page 2 over ws://desk");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a refresh that does not reach a body", () => {
  test("on a Failed node with the params it failed with answers that failure", async () => {
    const { realm, runtime, failures } = host();
    let bodies = 0;
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("no orders" as const);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            bodies += 1;
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const broken = runtime.handle(Broken);
    await errorOf(broken.read);
    expect(await errorOf(broken.refresh({ page: 1 }))).toEqual({
      _tag: "Failed",
      failure: "no orders",
    });
    expect(await errorOf(broken.refresh())).toEqual({ _tag: "Failed", failure: "no orders" });
    expect(bodies).toBe(0);
    expect(peek(realm, broken.params)).toEqual({ page: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("interrupted before its job runs writes no params and starts no acquire", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    const fiber = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    fiber.interruptUnsafe();
    await run(turns);
    expect(log).toEqual([]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    expect(readyResult(peek(realm, orders.state))._tag).toBe("Idle");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("params that are not plain data die with a TypeError, and the params stay", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    const exit = await Effect.runPromiseExit(orders.refresh({ page: Number.NaN, filter: "all" }));
    expect(Exit.isFailure(exit)).toBe(true);
    const defect = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(defect).toBeInstanceOf(TypeError);
    expect((defect as TypeError).message).toBe(
      "frond: node params hold only plain data, but params.page is NaN"
    );
    expect(log).toEqual([]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("takes its params when it is called, so a later write to them changes nothing", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    await run(orders.read);
    const params: { page: number; filter: string } = { page: 2, filter: "all" };
    const refreshing = orders.refresh(params);
    params.page = 9;
    await run(refreshing);
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
    expect(peek(realm, orders.params)).toEqual({ filter: "all", page: 2 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("after stop answers Stopped, and a handle taken after stop holds the first params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const kept = runtime.handle(Orders, { shopId: "a" });
    await run(runtime.stop);
    expect(await errorOf(kept.refresh({ page: 2, filter: "all" }))).toEqual({
      _tag: "Interrupted",
      reason: "Stopped",
    });
    const late = runtime.handle(Orders, { shopId: "b" });
    expect(await errorOf(late.refresh({ page: 2, filter: "all" }))).toEqual({
      _tag: "Interrupted",
      reason: "Stopped",
    });
    expect(peek(realm, late.params)).toEqual({ filter: "all", page: 1 });
    expect(peek(realm, late.refreshState)).toEqual({ _tag: "Settled" });
    expect(log).toEqual([]);
    expect(failures).toEqual([]);
  });

  test("after stop, params that are not plain data still die with their TypeError", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const kept = runtime.handle(Orders, { shopId: "a" });
    await run(runtime.stop);
    const defectOf = async (effect: Effect.Effect<void, Frond.ReadError>) => {
      const exit = await Effect.runPromiseExit(effect);
      return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    };
    const broken = { page: Number.NaN, filter: "all" };
    expect(await defectOf(kept.refresh(broken))).toBeInstanceOf(TypeError);
    const late = runtime.handle(Orders, { shopId: "b" });
    expect(await defectOf(late.refresh(broken))).toBeInstanceOf(TypeError);
    expect(log).toEqual([]);
    expect(failures).toEqual([]);
  });
});

describe("a node's params", () => {
  test("acquire, operations and refresh bodies read the params and the realm", async () => {
    const { realm, runtime, failures } = host();
    const realms: Array<boolean> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        params: Frond.Params(() => ({ seats: 2 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            realms.push(ctx.realm === realm);
            return yield* Effect.succeed(ctx.params.seats);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          seats: Frond.Operation(
            function* (ctx) {
              realms.push(ctx.realm === realm);
              return yield* Effect.succeed(ctx.params.seats);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
        refresh: Frond.Refresh(
          function* (ctx) {
            realms.push(ctx.realm === realm);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await run(desk.operations.seats())).toBe(2);
    await run(desk.refresh({ seats: 6 }));
    expect(await run(desk.operations.seats())).toBe(6);
    expect((await run(desk.read)).result).toBe(2);
    expect(realms).toEqual([true, true, true, true]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("first params that are not plain data throw a TypeError from handle", async () => {
    const { runtime, failures } = host();
    // @ts-expect-error params hold only plain data; the runtime refuses them where no type reaches
    class Dated extends Frond.Node(
      {
        name: "Dated",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<unknown>(),
        params: Frond.Params(() => ({ day: new Date(0) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
      }
    ) {}
    expect(() => runtime.handle(Dated)).toThrow(
      new TypeError("frond: node params hold only plain data, but params.day is a Date")
    );
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a node without params reads undefined, and its refresh takes no params", async () => {
    const { realm, runtime, failures } = host();
    const seen: Array<unknown> = [];
    class Clock extends Frond.Node(
      {
        name: "Clock",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            seen.push(ctx.params);
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            seen.push(ctx.params);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const clock = runtime.handle(Clock);
    await run(clock.read);
    await run(clock.refresh());
    expect(seen).toEqual([undefined, undefined]);
    expect(peek(realm, clock.params)).toBeUndefined();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("params handed to a node without params die with a TypeError, also after stop", async () => {
    const { realm, runtime, failures } = host();
    const seen: Array<unknown> = [];
    class Clock extends Frond.Node(
      {
        name: "Clock",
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
        refresh: Frond.Refresh(
          function* (ctx) {
            seen.push(ctx.params);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const defectOf = async (effect: Effect.Effect<void, Frond.ReadError>) => {
      const exit = await Effect.runPromiseExit(effect);
      return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    };
    // An untyped caller, as plain JavaScript or a cast is, reaches what no type refuses.
    const handed = (handle: { readonly refresh: (params?: unknown) => unknown }) =>
      handle.refresh({ page: 2 }) as Effect.Effect<void, Frond.ReadError>;
    const clock = runtime.handle(Clock);
    await run(clock.read);
    const refused = await defectOf(handed(clock));
    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as TypeError).message).toBe(
      "frond: a refresh was handed params, but its node declares none"
    );
    expect(seen).toEqual([]);
    expect(peek(realm, clock.params)).toBeUndefined();
    await run(runtime.stop);
    expect(await defectOf(handed(clock))).toBeInstanceOf(TypeError);
    expect(await defectOf(handed(runtime.handle(Clock)))).toBeInstanceOf(TypeError);
    expect(failures).toEqual([]);
  });

  test("a node without refresh has no refresh on its handle", async () => {
    const { runtime, failures } = host();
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
    expect("refresh" in runtime.handle(Plain)).toBe(false);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("the node factory", () => {
  test("refuses params without a refresh", () => {
    expect(() =>
      Frond.Node(
        {
          name: "Stuck",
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
        }
      )
    ).toThrow(
      new TypeError("frond: node Stuck declares params but no refresh, so nothing can change them")
    );
  });

  test("refuses an operation named refresh", () => {
    expect(() =>
      Frond.Node(
        {
          name: "Shadow",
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
            refresh: Frond.Operation(
              function* () {
                yield* Effect.void;
              },
              { timeout: "unbounded", admission: "queue" }
            ),
          },
        }
      )
    ).toThrow(
      new TypeError(
        "frond: node Shadow declares an operation named refresh, a name its refresh takes"
      )
    );
  });
});

describe("a dependency's refresh", () => {
  test("a dependent reads its dependency's params and refreshes it, pinned to the incarnation it read", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    let refreshOrders: ((params?: Page) => Effect.Effect<void, Frond.ReadError>) | undefined;
    class Board extends Frond.Node(
      {
        name: "Board",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({
          orders: Frond.Dependency.on(Orders, { shopId: "a" }),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            refreshOrders = ctx.dependencies.orders.refresh;
            return yield* Effect.succeed(label(peek(ctx.realm, ctx.dependencies.orders.params)));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          turn: Frond.Operation(
            function* (ctx, page: number) {
              yield* ctx.dependencies.orders.refresh({ page, filter: "all" });
              return label(peek(ctx.realm, ctx.dependencies.orders.params));
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const board = runtime.handle(Board);
    expect((await run(board.read)).result).toBe("all:1");
    expect(await run(board.operations.turn(4))).toBe("all:4");
    expect(log).toEqual(["acquire all:1", "refresh all:4"]);
    const pinned = refreshOrders;
    await run(runtime.handle(Orders, { shopId: "a" }).evict);
    if (pinned === undefined) {
      throw new Error("Board's acquire never ran");
    }
    expect(await errorOf(pinned({ page: 5, filter: "all" }))).toEqual({
      _tag: "Interrupted",
      reason: "Evicted",
    });
    // The evict brought the instance its pinned refresh named to rest, so the key reads its
    // first params again.
    await run(turns);
    expect(peek(realm, runtime.handle(Orders, { shopId: "a" }).params)).toEqual({
      filter: "all",
      page: 1,
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("params handed to a dependency without params die with a TypeError, and no body runs", async () => {
    const { runtime, failures } = host();
    const seen: Array<unknown> = [];
    class Clock extends Frond.Node(
      {
        name: "Clock",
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
        refresh: Frond.Refresh(
          function* (ctx) {
            seen.push(ctx.params);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Dial extends Frond.Node(
      {
        name: "Dial",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ clock: Frond.Dependency.on(Clock) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          // An untyped caller, as plain JavaScript or a cast is, reaches what no type refuses.
          nudge: Frond.Operation(
            function* (ctx) {
              const refresh = ctx.dependencies.clock.refresh as (
                params?: unknown
              ) => Effect.Effect<void>;
              yield* refresh({ page: 2 });
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const dial = runtime.handle(Dial);
    await run(dial.read);
    // The die is in the operation's body, so its caller reads it as the body's defect.
    const answered = await errorOf(dial.operations.nudge());
    const refused = answered?._tag === "Defect" ? answered.defect : undefined;
    expect(refused).toBeInstanceOf(TypeError);
    expect((refused as TypeError).message).toBe(
      "frond: a refresh was handed params, but its node declares none"
    );
    expect(seen).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

export const contracts = () => {
  class Listing extends Frond.Node(
    {
      name: "Listing",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<{ items: Box<string> }>(),
      params: Frond.Params(
        (key: { readonly shopId: string }): Page => ({ page: 1, filter: key.shopId })
      ),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const params: Page = ctx.params;
          const realm: Realm = ctx.realm;
          return yield* Effect.succeed({ items: Box.make(realm, label(params)) });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        page: Frond.Operation(
          function* (ctx) {
            const page: number = ctx.params.page;
            // @ts-expect-error params hold only their declared fields
            const sort = ctx.params.sort;
            return yield* Effect.succeed([page, sort] as const);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* (ctx) {
          const params: Page = ctx.params;
          const items: Box<string> = ctx.result.items;
          ctx.update((_read, write) => {
            write(items, label(params));
          });
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  class Plain extends Frond.Node(
    {
      name: "Plain",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<undefined>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const none: undefined = ctx.params;
          return yield* Effect.succeed(none);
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
  class Fixed extends Frond.Node(
    {
      name: "Fixed",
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
  // @ts-expect-error params hold only plain data
  Frond.Node(
    {
      name: "DatedParams",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params(() => ({ since: new Date(0) })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  // Params are a plain object at the top, as the runtime refuses any other value there.
  // @ts-expect-error params are a plain object, not a number
  Frond.Node(
    {
      name: "NumberParams",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params((): number => 1),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  // @ts-expect-error params are a plain object, not an array
  Frond.Node(
    {
      name: "ListParams",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params((): ReadonlyArray<string> => []),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  // @ts-expect-error params are a plain object, never `null`
  Frond.Node(
    {
      name: "MaybeParams",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params((): { readonly page: number } | null => null),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  // `JSON.parse` answers `any`, which may hold anything, at the top as in a field.
  const stored = "{}";
  // @ts-expect-error params typed `any` are not plain data
  Frond.Node(
    {
      name: "ParsedParams",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params(() => JSON.parse(stored)),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  // @ts-expect-error a params field typed `any` is not plain data
  Frond.Node(
    {
      name: "ParsedFilter",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      params: Frond.Params(() => ({ filter: JSON.parse(stored) })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  );
  const handles = (runtime: Frond.Runtime) => {
    const listing = runtime.handle(Listing, { shopId: "a" });
    const params: Computed<Page> = listing.params;
    const state: Computed<Frond.RefreshState> = listing.refreshState;
    const paged: Effect.Effect<void, Frond.ReadError> = listing.refresh({ page: 2, filter: "a" });
    const again = listing.refresh();
    // @ts-expect-error a refresh takes the whole params, never a patch of them
    const partial = listing.refresh({ page: 2 });
    // @ts-expect-error params set each field to its declared type
    const mistyped = listing.refresh({ page: "2", filter: "a" });
    // @ts-expect-error params name only declared fields
    const unknown = listing.refresh({ page: 2, filter: "a", sort: "date" });
    const plain = runtime.handle(Plain);
    const none: Computed<undefined> = plain.params;
    const refetched = plain.refresh();
    // @ts-expect-error a node without params takes none
    const handed = plain.refresh({ page: 2 });
    const fixed = runtime.handle(Fixed);
    // @ts-expect-error a node without a refresh has none on its handle
    const absent = fixed.refresh;
    return [
      params,
      state,
      paged,
      again,
      partial,
      mistyped,
      unknown,
      none,
      refetched,
      handed,
      absent,
    ];
  };
  Frond.Node(
    {
      name: "Board",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      dependencies: Frond.Dependencies(() => ({
        listing: Frond.Dependency.on(Listing, { shopId: "a" }),
        fixed: Frond.Dependency.on(Fixed),
      })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const params: Computed<Page> = ctx.dependencies.listing.params;
          const moved: Effect.Effect<void, Frond.ReadError> = ctx.dependencies.listing.refresh({
            page: 2,
            filter: "a",
          });
          // @ts-expect-error a dependency without a refresh offers none
          const absent = ctx.dependencies.fixed.refresh;
          return yield* Effect.succeed([params, moved, absent] as const);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  return [handles];
};

class CatalogRow extends Model.Schema<CatalogRow>("CatalogRow")({
  id: Schema.String,
  $title: Model.boxField(Schema.String),
}) {}

class CatalogModel extends Model.Schema<CatalogModel>("Catalog")({
  id: Schema.String,
  $total: Model.boxField(Schema.Number),
  $rows: Model.collectionField(CatalogRow, { keyOf: (row) => row.id }),
}) {}

/**
 * A catalog held as one model. Its refresh decodes the answer outside the recipe, restores it
 * inside `context.update`, then waits on the next gate in `gates`, if any. After that it fails for
 * the filter `broken` and interrupts itself for `interrupted`. The answer for `moved` has another
 * `id`.
 */
const catalogNode = (gates: Array<Deferred.Deferred<void>> = []) =>
  class Catalog extends Frond.Node(
    {
      name: "Catalog",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<CatalogModel>(),
      params: Frond.Params(() => ({ filter: "all" })),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          yield* Effect.void;
          return Model.decode(
            context.realm,
            CatalogModel
          )({ id: "shop", total: 1, rows: [{ id: "a", title: "Lamp" }] });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (context) {
          const next = Model.decode(
            context.realm,
            CatalogModel
          )({
            id: context.params.filter === "moved" ? "other" : "shop",
            total: 2,
            rows: [
              { id: "a", title: "Desk lamp" },
              { id: "b", title: "Chair" },
            ],
          });
          context.update((_read, write) => {
            write.restore(context.result, next);
          });
          const gate = gates.shift();
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          if (context.params.filter === "broken") {
            return yield* Effect.fail("broken" as const);
          }
          if (context.params.filter === "interrupted") {
            return yield* Effect.interrupt;
          }
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

const catalogOf = (realm: Realm, model: CatalogModel) =>
  Realm.untracked(realm, (read) => {
    const rows = read(model.$rows.keys).map((id) => read.row(model.$rows, id));
    return {
      total: read(model.$total),
      titles: rows.map((row) => (row === undefined ? undefined : read(row.$title))),
      rows,
    };
  });

describe("a model restored inside a refresh", () => {
  test("lands into the held instance, its rows under held keys kept, when the refresh succeeds", async () => {
    const { realm, runtime, failures } = host();
    const catalog = runtime.handle(catalogNode());
    const held = (await run(catalog.read)).result;
    const lamp = catalogOf(realm, held).rows[0];

    await run(catalog.refresh({ filter: "lamps" }));

    const after = catalogOf(realm, held);
    expect((await run(catalog.read)).result).toBe(held);
    expect(after.total).toBe(2);
    expect(after.titles).toEqual(["Desk lamp", "Chair"]);
    expect(after.rows[0]).toBe(lamp);
    expect(peek(realm, catalog.params)).toEqual({ filter: "lamps" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("does not show while the body still runs", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const catalog = runtime.handle(catalogNode([gate]));
    const held = (await run(catalog.read)).result;
    const moving = Effect.runFork(catalog.refresh({ filter: "lamps" }));
    await run(turns);

    expect(peek(realm, catalog.refreshState)).toEqual({ _tag: "Running" });
    expect(catalogOf(realm, held)).toMatchObject({ total: 1, titles: ["Lamp"] });

    release(gate);
    await run(Fiber.join(moving));
    expect(catalogOf(realm, held)).toMatchObject({ total: 2, titles: ["Desk lamp", "Chair"] });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is rolled back when the refresh fails after it", async () => {
    const { realm, runtime, failures } = host();
    const catalog = runtime.handle(catalogNode());
    const held = (await run(catalog.read)).result;
    const before = catalogOf(realm, held);

    expect(await errorOf(catalog.refresh({ filter: "broken" }))).toMatchObject({
      _tag: "Failed",
      failure: "broken",
    });

    const after = catalogOf(realm, held);
    expect(after.total).toBe(1);
    expect(after.titles).toEqual(["Lamp"]);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]).toBe(before.rows[0]);
    expect(peek(realm, catalog.params)).toEqual({ filter: "all" });
    expect(readyResult(peek(realm, catalog.validity.state))).toEqual({ _tag: "Current" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is rolled back when the body interrupts itself after it", async () => {
    const { realm, runtime, failures } = host();
    const catalog = runtime.handle(catalogNode());
    const held = (await run(catalog.read)).result;

    expect((await errorOf(catalog.refresh({ filter: "interrupted" })))._tag).toBe("Defect");

    expect(catalogOf(realm, held)).toMatchObject({ total: 1, titles: ["Lamp"] });
    expect(peek(realm, catalog.params)).toEqual({ filter: "all" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is rolled back when a superseding refresh fails", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const catalog = runtime.handle(catalogNode([gate]));
    const held = (await run(catalog.read)).result;
    const superseded = Effect.runFork(catalog.refresh({ filter: "lamps" }));
    await run(turns);

    expect(await errorOf(catalog.refresh({ filter: "broken" }))).toMatchObject({
      _tag: "Failed",
      failure: "broken",
    });
    expect(await errorOf(Fiber.join(superseded))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    release(gate);
    await run(turns);

    expect(catalogOf(realm, held)).toMatchObject({ total: 1, titles: ["Lamp"] });
    expect(peek(realm, catalog.params)).toEqual({ filter: "all" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("that fails leaves a stale value Stale", async () => {
    const { realm, runtime, failures } = host();
    const catalog = runtime.handle(catalogNode());
    const held = (await run(catalog.read)).result;
    await run(catalog.validity.invalidate);
    expect(readyResult(peek(realm, catalog.validity.state))._tag).toBe("Stale");

    expect(await errorOf(catalog.refresh({ filter: "broken" }))).toMatchObject({
      _tag: "Failed",
      failure: "broken",
    });

    expect(readyResult(peek(realm, catalog.validity.state))._tag).toBe("Stale");
    expect(catalogOf(realm, held)).toMatchObject({ total: 1, titles: ["Lamp"] });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("ends the refresh in Defect when a root plain field differs", async () => {
    const { realm, runtime, failures } = host();
    const catalog = runtime.handle(catalogNode());
    const held = (await run(catalog.read)).result;

    const error = await errorOf(catalog.refresh({ filter: "moved" }));

    expect(error._tag).toBe("Defect");
    expect(error._tag === "Defect" ? error.defect : undefined).toMatchObject({
      code: "sorus/restore-plain-field",
    });
    expect(held.id).toBe("shop");
    expect(catalogOf(realm, held)).toMatchObject({ total: 1, titles: ["Lamp"] });
    expect(peek(realm, catalog.params)).toEqual({ filter: "all" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a refresh handed a function of the landed params", () => {
  test("queues behind the refresh in flight and builds on what it landed", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(orders.read);
    const first = open();
    gates.push(first);
    const filtering = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    const more = Effect.runFork(orders.refresh((landed) => ({ ...landed, page: landed.page + 1 })));
    const evenMore = Effect.runFork(
      orders.refresh((landed) => ({ ...landed, page: landed.page + 1 }))
    );
    await run(turns);
    expect(peek(realm, orders.aimedParams)).toEqual({ page: 1, filter: "b" });
    release(first);
    await run(Fiber.join(filtering));
    await run(Fiber.join(more));
    await run(Fiber.join(evenMore));
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh b:2", "refresh b:3"]);
    expect(peek(realm, orders.params)).toEqual({ page: 3, filter: "b" });
    expect(peek(realm, orders.aimedParams)).toEqual({ page: 3, filter: "b" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is superseded by a later refresh handed whole params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(orders.read);
    const first = open();
    gates.push(first);
    const filtering = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    const more = Effect.runFork(orders.refresh((landed) => ({ ...landed, page: landed.page + 1 })));
    await run(turns);
    const other = Effect.runFork(orders.refresh({ page: 1, filter: "c" }));
    await run(turns);
    expect(peek(realm, orders.aimedParams)).toEqual({ page: 1, filter: "c" });
    release(first);
    expect(await errorOf(Fiber.join(filtering))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    expect(await errorOf(Fiber.join(more))).toEqual({ _tag: "Interrupted", reason: "Superseded" });
    await run(Fiber.join(other));
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh c:1"]);
    expect(peek(realm, orders.params)).toEqual({ page: 1, filter: "c" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is superseded by a later refresh handed the running refresh's params, which joins it", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(orders.read);
    const first = open();
    gates.push(first);
    const filtering = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    const more = Effect.runFork(orders.refresh((landed) => ({ ...landed, page: landed.page + 1 })));
    await run(turns);
    const back = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    expect(peek(realm, orders.aimedParams)).toEqual({ page: 1, filter: "b" });
    release(first);
    await run(Fiber.join(filtering));
    await run(Fiber.join(back));
    expect(await errorOf(Fiber.join(more))).toEqual({ _tag: "Interrupted", reason: "Superseded" });
    expect(log).toEqual(["acquire all:1", "refresh b:1"]);
    expect(peek(realm, orders.params)).toEqual({ page: 1, filter: "b" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("once its turn computed its params, one aimed at them, or handed none, joins it", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(orders.read);
    const first = open();
    const second = open();
    gates.push(first, second);
    const filtering = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    const more = Effect.runFork(orders.refresh((landed) => ({ ...landed, page: landed.page + 1 })));
    await run(turns);
    release(first);
    await run(Fiber.join(filtering));
    await run(turns);
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh b:2"]);
    const handedNone = Effect.runFork(orders.refresh());
    const same = Effect.runFork(orders.refresh({ page: 2, filter: "b" }));
    await run(turns);
    release(second);
    await run(Fiber.join(more));
    await run(Fiber.join(handedNone));
    await run(Fiber.join(same));
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh b:2"]);
    expect(peek(realm, orders.params)).toEqual({ page: 2, filter: "b" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("once its turn computed its params, one handed none joins it ahead of a function queued behind", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, gates), { shopId: "a" });
    await run(orders.read);
    const first = open();
    const second = open();
    const third = open();
    gates.push(first, second, third);
    const filtering = Effect.runFork(orders.refresh({ page: 1, filter: "b" }));
    await run(turns);
    const next = (landed: { readonly page: number; readonly filter: string }) => ({
      ...landed,
      page: landed.page + 1,
    });
    const more = Effect.runFork(orders.refresh(next));
    const evenMore = Effect.runFork(orders.refresh(next));
    await run(turns);
    release(first);
    await run(Fiber.join(filtering));
    await run(turns);
    const handedNone = Effect.runFork(orders.refresh());
    await run(turns);
    release(second);
    await run(Fiber.join(more));
    await run(Fiber.join(handedNone));
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh b:2", "refresh b:3"]);
    expect(evenMore.pollUnsafe()).toBeUndefined();
    release(third);
    await run(Fiber.join(evenMore));
    expect(log).toEqual(["acquire all:1", "refresh b:1", "refresh b:2", "refresh b:3"]);
    expect(peek(realm, orders.params)).toEqual({ page: 3, filter: "b" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("with nothing in flight, builds on the node's own params at once", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    expect(peek(realm, orders.aimedParams)).toEqual({ page: 1, filter: "all" });
    await run(orders.read);
    await run(orders.refresh((landed) => ({ ...landed, page: landed.page + 1 })));
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
    expect(peek(realm, orders.params)).toEqual({ page: 2, filter: "all" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a function that throws or answers no plain data is a defect of that refresh alone", async () => {
    const { realm, runtime } = host();
    const log: Array<string> = [];
    const orders = runtime.handle(ordersOf(log), { shopId: "a" });
    await run(orders.read);
    const thrown = await errorOf(
      orders.refresh(() => {
        throw new Error("no page");
      })
    );
    expect(thrown._tag).toBe("Defect");
    // As a function that throws in its turn: one report, and the refresh state holds the defect.
    expect(Frond.Report.from(thrown)?.code).toBe("frond/defect");
    expect(peek(realm, orders.refreshState)._tag).toBe("Defect");
    const notPlain = await errorOf(
      orders.refresh(() => ({ page: 2, filter: new Date() as unknown as string }))
    );
    expect(notPlain._tag).toBe("Defect");
    expect(peek(realm, orders.params)).toEqual({ page: 1, filter: "all" });
    await run(orders.refresh({ page: 5, filter: "all" }));
    expect(log).toEqual(["acquire all:1", "refresh all:5"]);
    await run(runtime.stop);
  });

  test("a function that throws answers the same Defect whether it ran at once or queued", async () => {
    const { runtime } = host();
    const log: Array<string> = [];
    const held: Array<Deferred.Deferred<void>> = [];
    const orders = runtime.handle(ordersOf(log, held), { shopId: "a" });
    await run(orders.read);
    const gate = open();
    held.push(gate);
    const first = Effect.runFork(orders.refresh({ page: 2, filter: "all" }));
    await run(turns);
    const queued = Effect.runFork(
      orders.refresh(() => {
        throw new Error("no page");
      })
    );
    await run(turns);
    release(gate);
    await run(Fiber.join(first));
    expect((await errorOf(Fiber.join(queued)))._tag).toBe("Defect");
    const immediate = await errorOf(
      orders.refresh(() => {
        throw new Error("no page");
      })
    );
    expect(immediate._tag).toBe("Defect");
    await run(runtime.stop);
  });
});
