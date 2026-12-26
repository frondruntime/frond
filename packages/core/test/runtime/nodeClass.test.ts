// A node class's instance: constructed by the runtime once per incarnation, after the acquire
// answers and before Ready, kept across a refresh, and made again after an evict.
import { describe, expect, test } from "bun:test";
import { Box, Computed, Realm } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { errorOf, host, run } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Box<V> | Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/** A desk whose class counts its seats, logs its construction, and adds a finalizer. */
const deskOf = (log: Array<string>) =>
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.structure<{ readonly room: string }>(),
      result: Frond.Result.type<{ seats: Box<number> }>(),
      params: Frond.Params((): { readonly floor: number } => ({ floor: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          log.push(`acquire ${ctx.key.room}`);
          yield* Effect.addFinalizer(() => Effect.sync(() => log.push("acquire closed")));
          return { seats: Box.make(ctx.realm, 2) };
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* (ctx, guests: number) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) =>
                  write(ctx.result.seats, read(ctx.result.seats) - guests)
                );
                return yield* Effect.succeed(ctx.self());
              })
            );
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {
    readonly free = Computed.make(this.realm, (read) => read(this.result.seats) > 0);
    readonly label = `${this.name} ${this.key.room}`;

    constructor() {
      super();
      log.push(`construct ${this.key.room}`);
      this.addFinalizer(() => log.push("class closed"));
    }

    book(guests: number) {
      return this.operations.book(guests);
    }
  };

describe("a node class", () => {
  test("is constructed once, after the acquire, and read answers the instance", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const Desk = deskOf(log);
    const handle = runtime.handle(Desk, { room: "a" });
    const desk = await run(handle.read);
    expect(desk).toBeInstanceOf(Desk);
    expect(desk).toBeInstanceOf(Frond.NodeBase);
    expect(log).toEqual(["acquire a", "construct a"]);
    expect(desk.label).toBe("Desk a");
    expect(desk.key).toEqual({ room: "a" });
    expect(desk.realm).toBe(realm);
    expect(peek(realm, desk.params)).toEqual({ floor: 1 });
    expect(peek(realm, desk.free)).toBe(true);
    expect(await run(handle.read)).toBe(desk);
    const state = peek(realm, handle.state);
    expect(state._tag === "Ready" && state.value).toBe(desk);
    expect(failures).toEqual([]);
  });

  test("its operations are the node's, answering Effects, and ctx.self() is the instance", async () => {
    const { realm, runtime, failures } = host();
    const Desk = deskOf([]);
    const desk = await run(runtime.handle(Desk, { room: "a" }).read);
    expect(await run(desk.book(2))).toBe(desk);
    expect(peek(realm, desk.free)).toBe(false);
    expect(failures).toEqual([]);
  });

  test("a refresh keeps the instance and changes its params", async () => {
    const { realm, runtime, failures } = host();
    const log: Array<string> = [];
    const Desk = deskOf(log);
    const handle = runtime.handle(Desk, { room: "a" });
    const desk = await run(handle.read);
    await run(handle.refresh({ floor: 2 }));
    expect(await run(handle.read)).toBe(desk);
    expect(peek(realm, desk.params)).toEqual({ floor: 2 });
    expect(log).toEqual(["acquire a", "construct a"]);
    expect(failures).toEqual([]);
  });

  test("an evict closes the class's finalizers before the acquire's, and the next read builds anew", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const Desk = deskOf(log);
    const handle = runtime.handle(Desk, { room: "a" });
    const first = await run(handle.read);
    await run(handle.evict);
    await run(Effect.yieldNow);
    const second = await run(handle.read);
    expect(second).not.toBe(first);
    expect(log).toEqual([
      "acquire a",
      "construct a",
      "class closed",
      "acquire closed",
      "acquire a",
      "construct a",
    ]);
    expect(failures).toEqual([]);
  });

  test("an operation the ended instance calls answers Interrupted, never reaching the next", async () => {
    const { runtime } = host();
    const Desk = deskOf([]);
    const handle = runtime.handle(Desk, { room: "a" });
    const first = await run(handle.read);
    await run(handle.evict);
    await run(handle.read);
    expect(await errorOf(first.book(1))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
  });

  test("the runtime's stop runs the class's finalizers", async () => {
    const { runtime } = host();
    const log: Array<string> = [];
    await run(runtime.handle(deskOf(log), { room: "a" }).read);
    await run(runtime.stop);
    expect(log.slice(2)).toEqual(["class closed", "acquire closed"]);
  });

  test("a throwing constructor fails the acquire with NodeConstructionFailed and closes its scope", async () => {
    const { runtime } = host();
    const log: Array<string> = [];
    const thrown = new Error("no seats");
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.sync(() => log.push("acquire closed")));
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {
      constructor() {
        super();
        this.addFinalizer(() => log.push("class closed"));
        throw thrown;
      }
    }
    const error = await errorOf(runtime.handle(Broken).read);
    expect(error).toEqual({
      _tag: "Failed",
      failure: new Frond.NodeConstructionFailed({ node: "Broken", cause: thrown }),
    });
    expect(log).toEqual(["class closed", "acquire closed"]);
  });

  test("a class constructed outside its runtime throws", () => {
    const Desk = deskOf([]);
    expect(() => new Desk()).toThrow(
      "frond: a node class is constructed by its runtime, once per incarnation; take its handle"
    );
  });

  test("a dependency view carries the dependency's instance, and ctx.self() in live is the instance", async () => {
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
            return yield* Effect.succeed(7);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {
      readonly doubled = this.result * 2;
    }
    class Wall extends Frond.Node(
      {
        name: "Wall",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ clock: Frond.Dependency.on(Clock) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.clock.node.doubled);
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          seen.push(ctx.self());
          yield* Effect.void;
        }),
      }
    ) {
      readonly hour = this.dependencies.clock.node.doubled + this.result;
    }
    const wall = await run(runtime.handle(Wall).read);
    expect(wall.hour).toBe(28);
    for (let turn = 0; turn < 10; turn += 1) {
      await run(Effect.yieldNow);
    }
    expect(seen).toEqual([wall]);
    expect(failures).toEqual([]);
  });

  test("Testing.replace constructs the fake's class", async () => {
    class Quote extends Frond.Node(
      {
        name: "Quote",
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
    ) {
      readonly kind: string = "real";
    }
    class FakeQuote extends Frond.Node(
      {
        name: "FakeQuote",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(2);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {
      readonly kind: string = "fake";
    }
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Quote, FakeQuote)] })
    );
    const quote = await run(runtime.handle(Quote).read);
    expect(quote.kind).toBe("fake");
    expect(quote.result).toBe(2);
  });
});

/** Type-only contracts of the class API, checked by the typecheck; never run. */
export const contracts = (): unknown => {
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
  class Rich extends Frond.Node(
    {
      name: "Rich",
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
        node: Frond.Operation(
          function* (ctx) {
            const base: Frond.NodeBase<number> = ctx.self();
            return yield* Effect.succeed(base.result);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {
    readonly extra = 1;
  }
  const { runtime } = host();
  // Any node class may throw while constructing, an empty one too, since no type sees a
  // constructor's body.
  const plain: Effect.Effect<Plain, Frond.ReadError<Frond.NodeConstructionFailed>> = runtime.handle(
    Plain
  ).read;
  // @ts-expect-error an empty class keeps its construction failure
  // @effect-diagnostics-next-line missingEffectError:off
  const plainNever: Effect.Effect<Plain, Frond.ReadError<never>> = runtime.handle(Plain).read;
  const rich: Effect.Effect<Rich, Frond.ReadError<Frond.NodeConstructionFailed>> = runtime.handle(
    Rich
  ).read;
  return [plain, plainNever, rich];
};
