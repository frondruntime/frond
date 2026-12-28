// A node is declared in two parts: `Frond.Node(declaration, behavior)`. The declaration holds types
// and data, its key, `result: Frond.Result.type<R>()`, its dependencies and params; the behavior
// holds `Frond.Acquire`, `Frond.Operation`, `Frond.Refresh` and `Frond.Live`, each taking the body
// first and its options after, typed by the declaration with no generics or annotations written.
import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../src/index";
import { host, run, turns } from "./runtime/runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Box<V>): V => Realm.untracked(realm, (read) => read(value));

class Shop extends Frond.Node(
  {
    name: "Shop",
    key: Frond.Key.structure<{ readonly id: string }>(),
    result: Frond.Result.type<{ readonly currency: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ currency: `${ctx.key.id}-EUR` });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

interface BasketKey {
  readonly shop: string;
}

interface BasketResult {
  readonly shop: string;
  readonly currency: string;
  readonly items: Box<ReadonlyArray<string>>;
  readonly watched: Box<number>;
}

class Basket extends Frond.Node(
  {
    name: "Basket",
    key: Frond.Key.structure<BasketKey>(),
    result: Frond.Result.type<BasketResult>(),
    dependencies: Frond.Dependencies((key) => ({
      shop: Frond.Dependency.on(Shop, { id: key.shop }),
    })),
    params: Frond.Params((key) => ({ page: key.shop.length })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        yield* Effect.void;
        return {
          shop: ctx.key.shop,
          currency: ctx.dependencies.shop.result.currency,
          items: Box.make(ctx.realm, [] as ReadonlyArray<string>),
          watched: Box.make(ctx.realm, 0),
        };
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      add: Frond.Operation(
        function* (ctx, item: string) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Effect.void;
              yield* Frond.Journal.update(stage, (read, write) =>
                write(ctx.result.items, [...read(ctx.result.items), item])
              );
              return `${ctx.key.shop}:${item}:${ctx.params.page}`;
            })
          );
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      clear: Frond.Operation(
        function* (ctx) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Effect.void;
              yield* Frond.Journal.update(stage, (_read, write) => write(ctx.result.items, []));
            })
          );
        },
        { timeout: "unbounded", admission: "latest" }
      ),
    },
    refresh: Frond.Refresh(
      function* (ctx) {
        yield* Effect.void;
        ctx.update((_read, write) => write(ctx.result.items, [`page ${ctx.params.page}`]));
      },
      { timeout: "unbounded" }
    ),
    live: Frond.Live(function* (ctx) {
      yield* Effect.void;
      ctx.update((read, write) => write(ctx.result.watched, read(ctx.result.watched) + 1));
    }),
  }
) {}

describe("the two-part node syntax", () => {
  test("the acquire, operations, refresh and live each read the node's typed parts", async () => {
    const { realm, runtime } = host();
    const basket = runtime.handle(Basket, { shop: "north" });
    const instance = await run(basket.read);
    expect(instance.result.currency).toBe("north-EUR");
    await run(turns);
    expect(peek(realm, instance.result.watched)).toBe(1);
    const added: string = await run(basket.operations.add("pear"));
    expect(added).toBe("north:pear:5");
    expect(peek(realm, instance.result.items)).toEqual(["pear"]);
    await run(basket.operations.clear());
    expect(peek(realm, instance.result.items)).toEqual([]);
    await run(basket.refresh({ page: 2 }));
    expect(peek(realm, instance.result.items)).toEqual(["page 2"]);
    await run(runtime.stop);
  });

  test("an acquire that answers another type than the declared result is refused", () => {
    Frond.Node(
      {
        name: "Wrong",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        // @ts-expect-error the acquire answers a number, the result is declared a string
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    );
  });

  test("an operation body reads the declared result's type, not unknown", () => {
    Frond.Node(
      {
        name: "Typed",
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
          bad: Frond.Operation(
            function* (ctx) {
              yield* Effect.void;
              // @ts-expect-error the result is a number, which has no length
              return ctx.result.length;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    );
  });

  test("an operation without its admission or timeout is refused", () => {
    expect(() =>
      Frond.Operation(
        function* () {
          yield* Effect.void;
        },
        // @ts-expect-error every operation names its admission and timeout
        {}
      )
    ).toThrow(TypeError);
  });

  test("an operation lifted out of its node is refused by name, and attaches once its ctx is typed", () => {
    const lifted = Frond.Operation(
      function* (ctx) {
        yield* Effect.void;
        // @ts-expect-error outside a node, the result is `DeclaredOutsideItsNode`
        return ctx.result.length;
      },
      { timeout: "unbounded", admission: "queue" }
    );
    const typed = Frond.Operation(
      function* (ctx: Frond.OperationContext<string>) {
        yield* Effect.void;
        return ctx.result.length;
      },
      { timeout: "unbounded", admission: "queue" }
    );
    const declaration = {
      name: "Lifted",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    };
    const acquire = Frond.Acquire(
      function* () {
        return yield* Effect.succeed("lifted");
      },
      { timeout: "unbounded" }
    );
    // @ts-expect-error a lifted body with its ctx untyped does not attach
    Frond.Node(declaration, { acquire, operations: { lifted } });
    Frond.Node(declaration, { acquire, operations: { typed } });
  });

  test("dependencies are read inside the node's own class, never from another holder", () => {
    class Base extends Frond.Node(
      { name: "Base", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("base");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Reader extends Frond.Node(
      {
        name: "Reader",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ base: Frond.Dependency.on(Base) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.base.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {
      get base(): string {
        return this.dependencies.base.result;
      }
    }
    const outside = (reader: Reader): unknown =>
      // @ts-expect-error a node's dependencies belong to its own class
      reader.dependencies;
    expect(outside).toBeFunction();
  });
});
