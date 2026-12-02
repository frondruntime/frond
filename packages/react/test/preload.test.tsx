import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Deferred, Effect } from "effect";
import { Activity, act, useState } from "react";
import { Preload } from "../src/index";
import { guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

/** A node named `name`, whose acquire logs its name and waits on `gate`, if any. */
const stationOf = (name: string, log: Array<string>, gate?: Deferred.Deferred<void>) =>
  class Station extends Frond.Node(
    {
      name,
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          log.push(`acquire ${name}`);
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return name;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

describe("Preload", () => {
  test("reads its layers in turn, then renders its children", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const session = open();
    const Session = stationOf("session", log, session);
    const Settings = stationOf("settings", log);
    const Orders = stationOf("orders", log);

    const view = await mount(
      runtime,
      <Preload nodes={[{ session: [Session] }, { settings: [Settings], orders: [Orders] }]}>
        <p>shown</p>
      </Preload>
    );
    expect(view.text()).toBe("loading");
    expect(log).toEqual(["acquire session"]);

    await settle(() => release(session));
    expect(view.text()).toBe("shown");
    expect(log).toEqual(["acquire session", "acquire settings", "acquire orders"]);
  });

  test("a layer may be a list of entries, whose nodes acquire side by side", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const gate = open();
    const stations = ["north", "south", "east"].map((name) =>
      stationOf(name, log, name === "south" ? gate : undefined)
    );

    const view = await mount(
      runtime,
      <Preload nodes={[stations.map((Station) => [Station] as const)]}>
        <p>shown</p>
      </Preload>
    );
    expect(view.text()).toBe("loading");
    expect(log).toEqual(["acquire north", "acquire south", "acquire east"]);

    await settle(() => release(gate));
    expect(view.text()).toBe("shown");
  });

  test("with no layers renders its children at once", async () => {
    const runtime = start();
    const view = await mount(
      runtime,
      <Preload nodes={[]}>
        <p>shown</p>
      </Preload>
    );
    expect(view.text()).toBe("shown");
  });

  test("a failed layer reaches the boundary, and the layers after it never acquire", async () => {
    const runtime = start();
    const log: Array<string> = [];
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("signed out" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Orders = stationOf("orders", log);

    const view = await mount(
      runtime,
      <Preload nodes={[{ session: [Session] }, { orders: [Orders] }]}>
        <p>shown</p>
      </Preload>
    );
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Failure", error: "signed out" }]);
    expect(log).toEqual([]);
  });

  test("under a hidden Activity reads its layers in turn, so the children show at once", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const session = open();
    const Session = stationOf("session", log, session);
    const Orders = stationOf("orders", log);
    let reveal: () => void = () => undefined;
    const Toggle = () => {
      const [mode, setMode] = useState<"hidden" | "visible">("hidden");
      reveal = () => setMode("visible");
      return (
        <Activity mode={mode}>
          <Preload nodes={[{ session: [Session] }, { orders: [Orders] }]}>
            <p>shown</p>
          </Preload>
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(log).toEqual(["acquire session"]);

    await settle(() => release(session));
    expect(log).toEqual(["acquire session", "acquire orders"]);

    await act(() => reveal());
    expect(view.text()).toBe("shown");
  });
});

export const contracts = () => {
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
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
  const Typed = () => (
    <>
      <Preload nodes={[{ orders: [Orders, { shopId: "a" }] }]}>shown</Preload>
      {/* @ts-expect-error each layer's entries take their node's arguments */}
      <Preload nodes={[{ orders: [Orders] }]}>shown</Preload>
      {/* @ts-expect-error a layer is a map of entries, not one entry */}
      <Preload nodes={[[Orders, { shopId: "a" }]]}>shown</Preload>
    </>
  );
  return Typed;
};
