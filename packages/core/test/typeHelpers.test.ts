// The type helpers that read a node class's declared types: its result, its operations as a caller
// holds them, its key, and one operation's input and output.
import { describe, expect, test } from "bun:test";
import { Box } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../src/index";
import { host, run } from "./runtime/runtimeTestFixtures";

/** True when `X` and `Y` are the same type, false otherwise. */
type Same<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

const holds = <_ extends true>(): true => true;

class Basket extends Frond.Node(
  {
    name: "Basket",
    key: Frond.Key.structure<{ readonly shop: string }>(),
    result: Frond.Result.type<{ items: Box<readonly string[]>; shop: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        yield* Effect.void;
        return { items: Box.make(ctx.realm, [] as ReadonlyArray<string>), shop: ctx.key.shop };
      },
      { timeout: "unbounded" }
    ),
    operations: {
      add: Frond.Operation(
        function* (ctx, item: string) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (read, write) =>
                write(ctx.result.items, [...read(ctx.result.items), item])
              );
              return yield* Effect.succeed(item.length);
            })
          );
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      clear: Frond.Operation(
        function* (ctx) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (_read, write) => write(ctx.result.items, []));
              yield* Effect.void;
            })
          );
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

class Clock extends Frond.Node(
  {
    name: "Clock",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(0);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

type BasketResult = { items: Box<ReadonlyArray<string>>; shop: string };

describe("the type helpers", () => {
  test("ResultOf names the value a node's acquire answers", () => {
    expect(holds<Same<Frond.ResultOf<typeof Basket>, BasketResult>>()).toBe(true);
    expect(holds<Same<Frond.ResultOf<typeof Clock>, number>>()).toBe(true);
    // @ts-expect-error The result is not a string.
    expect(holds<Same<Frond.ResultOf<typeof Clock>, string>>()).toBe(true);
  });

  test("KeyOf names a node's key, undefined for a singleton", () => {
    expect(holds<Same<Frond.KeyOf<typeof Basket>, { readonly shop: string }>>()).toBe(true);
    expect(holds<Same<Frond.KeyOf<typeof Clock>, undefined>>()).toBe(true);
  });

  test("OperationInput and OperationOutput name one operation's input and output", () => {
    expect(holds<Same<Frond.OperationInput<typeof Basket, "add">, string>>()).toBe(true);
    expect(holds<Same<Frond.OperationOutput<typeof Basket, "add">, number>>()).toBe(true);
    expect(holds<Same<Frond.OperationOutput<typeof Basket, "clear">, void>>()).toBe(true);
    // @ts-expect-error The node declares no operation named remove.
    type _Missing = Frond.OperationInput<typeof Basket, "remove">;
  });

  test("DependencyViews names the views a node's context holds for the dependencies it declares", () => {
    const declare = () => ({
      clock: Frond.Dependency.on(Clock),
      basket: Frond.Dependency.on(Basket, { shop: "north" }),
    });
    type Declared = ReturnType<typeof declare>;
    expect(
      holds<Same<Frond.DependencyViews<Declared>, Frond.NodeContext<Declared>["dependencies"]>>()
    ).toBe(true);
    expect(
      holds<
        Same<Frond.DependencyViews<Declared>["clock"]["result"], Frond.ResultOf<typeof Clock>>
      >()
    ).toBe(true);
  });

  test("ViewOf names one node as a dependent's acquire and refresh see it", () => {
    class Shelf extends Frond.Node(
      {
        name: "Shelf",
        key: Frond.Key.structure<{ readonly aisle: number }>(),
        result: Frond.Result.type<{ count: Box<number> }>(),
        params: Frond.Params(() => ({ sort: "name" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ count: Box.make(ctx.realm, ctx.key.aisle) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            ctx.update((_read, write) => write(ctx.result.count, 0));
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const declare = () => ({
      basket: Frond.Dependency.on(Basket, { shop: "north" }),
      shelf: Frond.Dependency.on(Shelf, { aisle: 3 }),
      clock: Frond.Dependency.on(Clock),
    });
    type Seen = Frond.NodeContext<ReturnType<typeof declare>>["dependencies"];
    expect(holds<Same<Frond.ViewOf<typeof Basket>, Seen["basket"]>>()).toBe(true);
    expect(holds<Same<Frond.ViewOf<typeof Shelf>, Seen["shelf"]>>()).toBe(true);
    expect(holds<Same<Frond.ViewOf<typeof Clock>, Seen["clock"]>>()).toBe(true);
    // A view of a node with a refresh holds it; one without holds none.
    expect(holds<Same<"refresh" extends keyof Seen["shelf"] ? true : false, true>>()).toBe(true);
    expect(holds<Same<"refresh" extends keyof Seen["clock"] ? true : false, false>>()).toBe(true);
  });

  test("OperationsOf is the operations a handle and an instance hold", async () => {
    const { runtime } = host();
    const handle = runtime.handle(Basket, { shop: "corner" });
    const operations: Frond.OperationsOf<typeof Basket> = handle.operations;
    const basket = await run(handle.read);
    const fromInstance: Frond.OperationsOf<typeof Basket> = basket.operations;
    expect(await run(operations.add("pear"))).toBe(4);
    expect(fromInstance).toBe(basket.operations);
    expect(holds<Same<keyof Frond.OperationsOf<typeof Basket>, "add" | "clear">>()).toBe(true);
    expect(holds<Same<Frond.OperationsOf<typeof Clock>, Readonly<Record<never, never>>>>()).toBe(
      true
    );
  });
});
