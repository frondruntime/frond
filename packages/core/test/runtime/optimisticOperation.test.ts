// An optimistic operation: an operation declared `optimistic: true` shows the writes its body stages with
// `ctx.update` while the body runs, as an optimistic change. They land as the call succeeds and
// are taken back as it fails, is left by its caller, or its incarnation ends. A call waiting for
// the lane shows nothing until its body runs, and every read, a refresh body's among them, sees
// what shows.
import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

interface ShelfResult {
  readonly $items: Box<ReadonlyArray<string>>;
}

interface Add {
  readonly item: string;
  readonly fail?: true;
}

// A shelf whose `add` shows its item at once and waits on a gate before it answers. `hidden`
// stages the same write without showing it, and `refresh` records what it reads as it starts.
const shelfOf = (
  realm: Realm,
  gates: Array<Deferred.Deferred<void>>,
  seen: Array<ReadonlyArray<string>> = []
) =>
  class Shelf extends Frond.Node(
    {
      name: "Shelf",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<ShelfResult>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ $items: Box.make<ReadonlyArray<string>>(realm, []) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          seen.push(Realm.untracked(realm, (read) => read(ctx.result.$items)));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        add: Frond.Operation(
          function* (ctx, input: Add) {
            return yield* Frond.Journal.stage(
              (stage) =>
                Effect.gen(function* () {
                  yield* Frond.Journal.update(stage, (read, write) => {
                    write(ctx.result.$items, [...read(ctx.result.$items), input.item]);
                  });
                  // The body reads its own guess too.
                  seen.push(Realm.untracked(realm, (read) => read(ctx.result.$items)));
                  const gate = gates.shift();
                  if (gate !== undefined) {
                    yield* Deferred.await(gate);
                  }
                  if (input.fail === true) {
                    return yield* Effect.fail("refused" as const);
                  }
                  return input.item;
                }),
              { optimistic: true }
            );
          },
          { timeout: "unbounded", admission: "queue" }
        ),
        hidden: Frond.Operation(
          function* (ctx, input: Add) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  write(ctx.result.$items, [...read(ctx.result.$items), input.item]);
                });
                const gate = gates.shift();
                if (gate !== undefined) {
                  yield* Deferred.await(gate);
                }
                return input.item;
              })
            );
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {};

const peek = <V>(realm: Realm, box: Box<V>): V => Realm.untracked(realm, (read) => read(box));

describe("an optimistic operation", () => {
  test("shows its write while the body runs, and lands it as the call succeeds", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const shelf = runtime.handle(shelfOf(realm, [gate]));
    const { $items } = (await run(shelf.read)).result;
    const watched: Array<ReadonlyArray<string>> = [];
    const stop = Realm.watch(
      realm,
      (read) => read($items),
      (items) => {
        watched.push(items);
      }
    );
    const call = Effect.runFork(shelf.operations.add({ item: "a" }));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["a"]);
    release(gate);
    expect(await run(Fiber.join(call))).toBe("a");
    expect(peek(realm, $items)).toEqual(["a"]);
    // Shown, then landed: the landing replays the recipe, whose new array a watcher hears again,
    // with nothing between the two.
    expect(watched).toEqual([["a"], ["a"]]);
    stop();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("without `optimistic`, shows nothing until the call lands", async () => {
    const { realm, runtime } = host();
    const gate = open();
    const shelf = runtime.handle(shelfOf(realm, [gate]));
    const { $items } = (await run(shelf.read)).result;
    const call = Effect.runFork(shelf.operations.hidden({ item: "a" }));
    await run(turns);
    expect(peek(realm, $items)).toEqual([]);
    release(gate);
    await run(Fiber.join(call));
    expect(peek(realm, $items)).toEqual(["a"]);
    await run(runtime.stop);
  });

  test("takes its write back as the call fails", async () => {
    const { realm, runtime } = host();
    const gate = open();
    const shelf = runtime.handle(shelfOf(realm, [gate]));
    const { $items } = (await run(shelf.read)).result;
    const call = Effect.runFork(Effect.flip(shelf.operations.add({ item: "a", fail: true })));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["a"]);
    release(gate);
    expect(await run(Fiber.join(call))).toEqual({ _tag: "Failed", failure: "refused" });
    expect(peek(realm, $items)).toEqual([]);
    await run(runtime.stop);
  });

  test("takes its write back once its last caller leaves", async () => {
    const { realm, runtime } = host();
    const gate = open();
    const shelf = runtime.handle(shelfOf(realm, [gate]));
    const { $items } = (await run(shelf.read)).result;
    const call = Effect.runFork(shelf.operations.add({ item: "a" }));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["a"]);
    await run(Fiber.interrupt(call));
    await run(turns);
    expect(peek(realm, $items)).toEqual([]);
    await run(runtime.stop);
  });

  test("takes its write back as an evict ends its incarnation, once the body released", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const shelf = runtime.handle(shelfOf(realm, [gate]));
    const { $items } = (await run(shelf.read)).result;
    const call = Effect.runFork(Effect.flip(shelf.operations.add({ item: "a" })));
    await run(turns);
    await run(shelf.evict);
    expect(await run(Fiber.join(call))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    expect(peek(realm, $items)).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("waiting in the lane shows nothing until its body runs", async () => {
    const { realm, runtime } = host();
    const first = open();
    const second = open();
    const shelf = runtime.handle(shelfOf(realm, [first, second]));
    const { $items } = (await run(shelf.read)).result;
    const running = Effect.runFork(shelf.operations.add({ item: "a" }));
    await run(turns);
    const waiting = Effect.runFork(shelf.operations.add({ item: "b" }));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["a"]);
    release(first);
    await run(Fiber.join(running));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["a", "b"]);
    release(second);
    await run(Fiber.join(waiting));
    expect(peek(realm, $items)).toEqual(["a", "b"]);
    await run(runtime.stop);
  });

  test("is seen by reads at rest: the body's own and a refresh queued behind it", async () => {
    const { realm, runtime } = host();
    const gate = open();
    const seen: Array<ReadonlyArray<string>> = [];
    const shelf = runtime.handle(shelfOf(realm, [gate], seen));
    await run(shelf.read);
    const call = Effect.runFork(Effect.flip(shelf.operations.add({ item: "a", fail: true })));
    await run(turns);
    const refreshing = Effect.runFork(shelf.refresh());
    await run(turns);
    release(gate);
    await run(Fiber.join(call));
    await run(Fiber.join(refreshing));
    // The body saw its guess; the refresh ran after the failed call took it back.
    expect(seen).toEqual([["a"], []]);
    await run(runtime.stop);
  });

  test("is taken back by the time stop answers, and takes no write, though its body releases past the close limit", async () => {
    const realm = Realm.make();
    const failures: Array<unknown> = [];
    const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
    const runtime = Effect.runSync(
      makeRuntime({ closeTimeout: "50 millis", realm, scheduler, sinks: [] })
    );
    const cancelled = open();
    class Basket extends Frond.Node(
      { name: "Basket", key: Frond.Key.singleton(), result: Frond.Result.type<ShelfResult>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ $items: Box.make<ReadonlyArray<string>>(realm, []) });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          add: Frond.Operation(
            function* (ctx, item: string) {
              return yield* Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (read, write) => {
                      write(ctx.result.$items, [...read(ctx.result.$items), item]);
                    });
                    // A request whose cancel the server acknowledges only later, with a write of its
                    // own once it does.
                    return yield* Effect.onInterrupt(Effect.never, () =>
                      Effect.andThen(
                        Deferred.await(cancelled),
                        Frond.Journal.update(stage, (read, write) => {
                          write(ctx.result.$items, [...read(ctx.result.$items), "late"]);
                        })
                      )
                    );
                  }),
                { optimistic: true }
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const basket = runtime.handle(Basket);
    const { $items } = (await run(basket.read)).result;
    const call = Effect.runFork(Effect.flip(basket.operations.add("guess")));
    await run(turns);
    expect(peek(realm, $items)).toEqual(["guess"]);
    await run(Effect.ignore(runtime.stop));
    const atStop = peek(realm, $items);
    const heard: Array<ReadonlyArray<string>> = [];
    Realm.watch(
      realm,
      (read) => read($items),
      (items) => {
        heard.push(items);
      }
    );
    expect(await run(Fiber.join(call))).toEqual({ _tag: "Interrupted", reason: "Stopped" });
    release(cancelled);
    await run(turns);
    expect({ atStop, heard, after: peek(realm, $items) }).toEqual({
      atStop: [],
      heard: [],
      after: [],
    });
  });

  test("shows to reads at rest while a refresh recipe reads confirmed values", async () => {
    const { realm, runtime } = host();
    const gate = open();
    const shelfClass = shelfOf(realm, [gate]);
    class Count extends Frond.Node(
      {
        name: "Count",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ readonly $count: Box<number> }>(),
        dependencies: Frond.Dependencies(() => ({ shelf: Frond.Dependency.on(shelfClass) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ $count: Box.make(realm, -1) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            ctx.update((read, write) => {
              write(ctx.result.$count, read(ctx.dependencies.shelf.result.$items).length);
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const shelf = runtime.handle(shelfClass);
    const count = runtime.handle(Count);
    const { $items } = (await run(shelf.read)).result;
    const { $count } = (await run(count.read)).result;
    const call = Effect.runFork(shelf.operations.add({ item: "a" }));
    await run(turns);
    await run(count.refresh());
    // The count was written from the confirmed items, so it never holds what the guess implied.
    expect([peek(realm, $items), peek(realm, $count)]).toEqual([["a"], 0]);
    release(gate);
    await run(Fiber.join(call));
    await run(runtime.stop);
  });
});

// Types only: `optimistic` is an operation's option, and a boolean.
export const refused = (): ReadonlyArray<unknown> => {
  const notBoolean = Frond.Operation(
    function* () {
      yield* Effect.void;
    },
    // @ts-expect-error optimistic is true or false
    { timeout: "unbounded", admission: "queue", optimistic: "yes" }
  );
  const onRefresh = Frond.Refresh(
    function* () {
      yield* Effect.void;
    },
    // @ts-expect-error a refresh shows nothing until it lands
    { timeout: "unbounded", optimistic: true }
  );
  return [notBoolean, onRefresh];
};
