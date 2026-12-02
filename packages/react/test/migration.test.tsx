// Migration proofs for the React adapter: each 0.x hook or component 1.0 does not carry as such,
// shown covered by what 1.0 has, written as an app moving to 1.0 would write it.
import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { act } from "react";
import { useHandle, useNode } from "../src/index";
import { guardEachTest, mount, start } from "./reactTestFixtures";

guardEachTest();

describe("0.x useNodeCurrent, a read with no demand", () => {
  test("useHandle(...).state shows the node's state without acquiring it, and its value once read", async () => {
    const runtime = start();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(4);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Current = () => {
      const state = useValue(useHandle(Desk).state);
      return <p>{state._tag === "Ready" ? `seats ${state.value.result}` : state._tag}</p>;
    };

    const view = await mount(runtime, <Current />);
    expect(view.text()).toBe("Idle");
    expect(acquires).toBe(0);

    await act(() => Effect.runPromise(runtime.handle(Desk).read));
    expect(view.text()).toBe("seats 4");
    expect(acquires).toBe(1);
  });
});

describe("0.x TestFrondProvider", () => {
  test("FrondProvider over a Testing.start runtime renders a ready fake's value", async () => {
    // The server a real acquire would reach; a test never reaches it.
    const fetchProfile: Effect.Effect<{ readonly name: string }, "offline"> =
      Effect.fail("offline");
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ readonly name: string }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* fetchProfile;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const runtime = await Effect.runPromise(
      Testing.start({ replace: [Testing.ready(Profile, () => ({ name: "ann" }))] })
    );
    const Name = () => <p>{useNode(Profile).result.name}</p>;

    const view = await mount(runtime, <Name />);
    expect(view.text()).toBe("ann");
    await act(() => Effect.runPromise(runtime.stop));
  });
});
