// A key given with a field its key type does not declare is refused where it is given.
import { Effect } from "effect";
import { Frond } from "../../src/index";

declare const runtime: Frond.Runtime;

class Shop extends Frond.Node(
  {
    name: "Shop",
    key: Frond.Key.structure<{ readonly shopId: string; readonly region?: string }>(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key.shopId);
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class Tagged extends Frond.Node(
  {
    name: "Tagged",
    key: Frond.Key.structure<{
      readonly shop: { readonly id: string };
      readonly tags: ReadonlyArray<string>;
      readonly at: readonly [number, number];
    }>(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key.shop.id);
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class Either extends Frond.Node(
  {
    name: "Either",
    key: Frond.Key.structure<
      { readonly kind: "a"; readonly id: string } | { readonly kind: "b"; readonly n: number }
    >(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key.kind);
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class User extends Frond.Node(
  { name: "User", key: Frond.Key.structure<string>(), result: Frond.Result.type<string>() },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key);
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class Pair extends Frond.Node(
  {
    name: "Pair",
    key: Frond.Key.structure<
      readonly [{ readonly id: string }, { readonly id: string; readonly label: string }]
    >(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key[0].id);
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class Listed extends Frond.Node(
  {
    name: "Listed",
    key: Frond.Key.structure<{ readonly shops: ReadonlyArray<{ readonly id: string }> }>(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key.shops.length.toString());
      },
      { timeout: "unbounded" }
    ),
  }
) {}
class Desk extends Frond.Node(
  { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("desk");
      },
      { timeout: "unbounded" }
    ),
  }
) {}

const row = { shopId: "a", title: "x" };
const exact = { shopId: "a" };
const withRegion: { readonly shopId: string; readonly region: string } = {
  shopId: "a",
  region: "eu",
};
declare const orderKey: { readonly shopId: string; readonly orderId: string };
const wideNested = { shop: { id: "a", name: "n" }, tags: ["x"], at: [1, 2] as const };
const goodNested = { shop: { id: "a" }, tags: ["x", "y"], at: [1, 2] as const };
declare const eitherKey:
  | { readonly kind: "a"; readonly id: string }
  | { readonly kind: "b"; readonly n: number };
declare const wideEither: { readonly kind: "a"; readonly id: string; readonly more: number };
declare const shopKey: Frond.KeyOf<typeof Shop>;
declare const id: string;
declare const flag: boolean;
const goodPair = [{ id: "a" }, { id: "b", label: "ok" }] as const;
const widePair = [
  { id: "a", label: "extra" },
  { id: "b", label: "ok" },
] as const;
declare const nestedUnion: {
  readonly shop: { readonly id: string } | { readonly id: string; readonly name: string };
  readonly tags: ReadonlyArray<string>;
  readonly at: readonly [number, number];
};
declare const listedUnion: {
  readonly shops: ReadonlyArray<
    { readonly id: string } | { readonly id: string; readonly name: string }
  >;
};
declare const unionGiven:
  | { readonly shopId: string }
  | { readonly shopId: string; readonly title: string };

// Accepted.
export const accepted = [
  runtime.handle(Shop, { shopId: "a" }),
  runtime.handle(Shop, { shopId: "a", region: "eu" }),
  runtime.handle(Shop, exact),
  runtime.handle(Shop, withRegion),
  runtime.handle(Shop, shopKey),
  runtime.handle(Shop, { ...exact }),
  runtime.handle(Shop, { ...exact, region: "eu" }),
  runtime.handle(Tagged, goodNested),
  runtime.handle(Tagged, { shop: { id: "a" }, tags: [], at: [0, 0] }),
  runtime.handle(Either, { kind: "a", id: "1" }),
  runtime.handle(Either, { kind: "b", n: 1 }),
  runtime.handle(Either, eitherKey),
  runtime.handle(User, "u1"),
  runtime.handle(User, id),
  runtime.handle(User, `user-${id}`),
  runtime.handle(Desk),
  runtime.handle(Pair, goodPair),
  runtime.handle(Pair, [{ id: "a" }, { id: "b", label: "ok" }]),
  runtime.handle(Listed, { shops: [{ id: "a" }] }),
  runtime.handle(Shop, flag ? exact : { shopId: "b" }),
  // A limit of a type-only key: TypeScript reduces this union to its narrower member, since the
  // wider one is its subtype, so the row's field is gone before the key is checked.
  runtime.handle(Shop, flag ? exact : row),
];

// Refused.
export const refused = [
  runtime.handle(Shop, row), // MARK variable
  runtime.handle(Shop, orderKey), // MARK wider key
  runtime.handle(Shop, { ...orderKey }), // MARK spread
  runtime.handle(Tagged, wideNested), // MARK nested
  runtime.handle(Either, wideEither), // MARK union
  runtime.handle(Shop, { shopId: "a", title: "x" }), // MARK literal
  runtime.handle(Shop, { shopId: 1 }), // MARK wrong type
  runtime.handle(Shop), // MARK left out
  runtime.handle(Shop, unionGiven), // MARK union variable
  runtime.handle(Desk, { a: 1 }), // MARK singleton with key
  runtime.handle(Pair, widePair), // MARK tuple position
  runtime.handle(Tagged, nestedUnion), // MARK nested union
  runtime.handle(Listed, listedUnion), // MARK element union
];

export class Order extends Frond.Node(
  {
    name: "Order",
    key: Frond.Key.structure<{ readonly shopId: string; readonly orderId: string }>(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies((key) => ({
      good: Frond.Dependency.on(Shop, { shopId: key.shopId }),
      desk: Frond.Dependency.on(Desk),
      wide: Frond.Dependency.on(Shop, key), // MARK dependency
      either: Frond.Dependency.on(Shop, flag ? { shopId: key.shopId } : key), // MARK dependency union
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.dependencies.good.result);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// A key type no key could fill is refused where it is declared.
export const neverKey = Frond.Key.structure<never>(); // MARK never key
