import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Preload, useHandle, useNode, useNodeRead, useNodes } from "../../src/index";

class Shop extends Frond.Node(
  {
    name: "Shop",
    key: Frond.Key.structure<{ readonly shopId: string }>(),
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
class Orders extends Frond.Node(
  {
    name: "Orders",
    key: Frond.Key.structure<{ readonly shopId: string }>(),
    result: Frond.Result.type<string>(),
    params: Frond.Params((): { readonly page: number } => ({ page: 1 })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(ctx.key.shopId);
      },
      { timeout: "unbounded" }
    ),
    refresh: Frond.Refresh(function* () {}, { timeout: "unbounded" }),
  }
) {}

const row = { shopId: "a", title: "x" };
const exact = { shopId: "a" };
declare const unionGiven:
  | { readonly shopId: string }
  | { readonly shopId: string; readonly title: string };

export const Accepted = () => {
  useNode(Shop, { shopId: "a" });
  useNode(Shop, exact);
  useNodeRead(Shop, exact);
  useHandle(Shop, exact);
  useNode(Orders, exact, { page: 2 });
  useNode(Orders, exact, Frond.Params.keep);
  useNodes({ shop: [Shop, exact], orders: [Orders, exact, { page: 2 }] });
  useNodes([
    [Shop, exact],
    [Shop, { shopId: "b" }],
  ]);
  return <Preload nodes={[{ shop: [Shop, exact] }]}>ok</Preload>;
};

export const Refused = () => {
  useNode(Shop, row); // MARK useNode
  useNodeRead(Shop, row); // MARK useNodeRead
  useHandle(Shop, row); // MARK useHandle
  useNode(Orders, row, { page: 2 }); // MARK useNode with params
  useNodes({ shop: [Shop, row] }); // MARK useNodes map
  useNodes([[Shop, row]]); // MARK useNodes list
  useNode(Shop, unionGiven); // MARK useNode union
  useNodes({ orders: [Orders, row, { page: 2 }] }); // MARK useNodes with params
  useNode(Orders, unionGiven, { page: 2 }); // MARK useNode params union
  useNodeRead(Orders, unionGiven, { page: 2 }); // MARK useNodeRead params union
  useNodes({ orders: [Orders, unionGiven, { page: 2 }] }); // MARK useNodes params union
  return <Preload nodes={[{ shop: [Shop, row] }]}>no</Preload>; // MARK Preload
};
