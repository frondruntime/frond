import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect, Fiber, Stream } from "effect";
import { act, useState } from "react";
import { usePublish } from "../src/index";
import { guardEachTest, mount, start } from "./reactTestFixtures";

guardEachTest();

const clicks = Frond.Channel.define<number>("clicks");

describe("usePublish", () => {
  test("answers the same function on every render, which publishes on the runtime's channel", async () => {
    const runtime = start();
    const publishes: Array<(value: number) => void> = [];
    let rerender: () => void = () => undefined;
    const Button = () => {
      const [, setCount] = useState(0);
      rerender = () => setCount((count) => count + 1);
      publishes.push(usePublish(clicks));
      return <p>button</p>;
    };

    const view = await mount(runtime, <Button />);
    await act(() => rerender());
    expect(view.text()).toBe("button");
    expect(publishes.length).toBeGreaterThan(1);
    expect(new Set(publishes).size).toBe(1);

    const publish = publishes[0] as (value: number) => void;
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const consumer = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(runtime.subscribe(clicks), 2)),
          { startImmediately: true }
        );
        expect(publish(1)).toBeUndefined();
        publish(2);
        return yield* Fiber.join(consumer);
      })
    );
    expect(seen).toEqual([1, 2]);
  });
});

export const contracts = () => {
  const Typed = () => {
    const publish: (value: number) => void = usePublish(clicks);
    // @ts-expect-error the function publishes the channel's type alone
    publish("one");
    return null;
  };
  return Typed;
};
