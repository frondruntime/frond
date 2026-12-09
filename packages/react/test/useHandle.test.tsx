import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { act, useState } from "react";
import { useHandle } from "../src/index";
import { guardEachTest, mount, start } from "./reactTestFixtures";

guardEachTest();

describe("useHandle", () => {
  test("names the runtime's handle on every render, starts no acquire, and renders nothing again when the node changes", async () => {
    const runtime = start();
    let acquires = 0;
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquires += 1;
            return yield* Effect.succeed(`orders of ${ctx.key.shopId}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const handles: Array<unknown> = [];
    let rerender: () => void = () => undefined;
    const Actions = () => {
      const [, setCount] = useState(0);
      rerender = () => setCount((count) => count + 1);
      handles.push(useHandle(Orders, { shopId: "a" }));
      return <p>actions</p>;
    };

    const view = await mount(runtime, <Actions />);
    await act(() => rerender());
    expect(view.text()).toBe("actions");
    expect(acquires).toBe(0);
    const renders = handles.length;
    expect(new Set(handles)).toEqual(new Set([runtime.handle(Orders, { shopId: "a" })]));

    await act(() => Effect.runPromise(runtime.handle(Orders, { shopId: "a" }).read));
    expect(acquires).toBe(1);
    expect(handles).toHaveLength(renders);
  });
});

export const contracts = () => {
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(4);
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
  const Typed = () => {
    const read: Effect.Effect<{ readonly result: number }, Frond.ReadError> = useHandle(Orders, {
      shopId: "a",
    }).read;
    // @ts-expect-error useHandle takes the key alone, never params
    useHandle(Orders, { shopId: "a" }, { page: 2 });
    // @ts-expect-error a keyed node needs its key
    useHandle(Orders);
    return read;
  };
  return Typed;
};
