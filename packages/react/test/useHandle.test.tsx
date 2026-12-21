import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { useValue } from "@frondruntime/sorus-react";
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
  // The real clock and Bun.gc: the handle must be collected for its key to lose it.
  test("a component that shows the handle's state follows its key after garbage collection", async () => {
    const runtime = start();
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Label = () => <p>{useValue(useHandle(Row, { id: 1 }).state)._tag}</p>;
    const view = await mount(runtime, <Label />);
    expect(view.text()).toBe("Idle");
    for (let round = 0; round < 8; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      Bun.gc(true);
    }
    await act(async () => {
      await Effect.runPromise(runtime.handle(Row, { id: 1 }).read);
    });
    expect(view.text()).toBe("Ready");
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
