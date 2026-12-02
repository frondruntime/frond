// React 19's concurrent features over the hooks: a transition and a deferred value keep the
// value shown while the next key acquires, an action calls an operation through
// `Frond.runEffect`, an optimistic value hands over to the node's without a flash, and a hidden
// `Activity` pre-renders a `useNode` read so the node is warm when shown.
import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect } from "effect";
import {
  Activity,
  act,
  Suspense,
  useActionState,
  useDeferredValue,
  useOptimistic,
  useState,
  useTransition,
} from "react";
import { useHandle, useNode } from "../src/index";
import { guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

/** Orders of a shop; the acquire of a shop named in `held` waits on that gate. */
const ordersOf = (
  acquired: Array<string>,
  held: Readonly<Record<string, Deferred.Deferred<void>>> = {}
) =>
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          acquired.push(ctx.key.shopId);
          const gate = held[ctx.key.shopId];
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return `orders of ${ctx.key.shopId}`;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

class Full {
  readonly _tag = "Full";
}

/** A desk of four seats whose `book` operation waits on the next gate in `gates`, if any. */
const deskOf = (gates: Array<Deferred.Deferred<void>> = []) =>
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ seats: number; booked: Box<number> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ seats: 4, booked: Box.make(ctx.realm, 0) });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* (ctx, guests: number) {
            const gate = gates.shift();
            if (gate !== undefined) {
              yield* Deferred.await(gate);
            }
            if (guests > ctx.result.seats) {
              return yield* Effect.fail(new Full());
            }
            Realm.update(ctx.realm, (read, write) => {
              write(ctx.result.booked, read(ctx.result.booked) + guests);
            });
            return guests;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {};

describe("useNode under React 19's concurrent features", () => {
  test("a key changed in a transition keeps the value shown, pending, until the new one is ready", async () => {
    const runtime = start();
    const acquired: Array<string> = [];
    const gate = open();
    const Orders = ordersOf(acquired, { b: gate });
    const List = ({ shopId }: { readonly shopId: string }) => (
      <p>{useNode(Orders, { shopId }).result}</p>
    );
    let pick: (shopId: string) => void = () => undefined;
    const Picker = () => {
      const [shopId, setShopId] = useState("a");
      const [pending, startTransition] = useTransition();
      pick = (next) => startTransition(() => setShopId(next));
      return (
        <>
          {pending ? "pending|" : ""}
          <List shopId={shopId} />
        </>
      );
    };

    const view = await mount(runtime, <Picker />);
    expect(view.text()).toBe("orders of a");

    await settle(() => pick("b"));
    expect(view.text()).toBe("pending|orders of a");
    expect(acquired).toEqual(["a", "b"]);

    await settle(() => release(gate));
    expect(view.text()).toBe("orders of b");
    expect(acquired).toEqual(["a", "b"]);
  });

  test("a deferred key keeps the value shown while the new key acquires", async () => {
    const runtime = start();
    const acquired: Array<string> = [];
    const gate = open();
    const Orders = ordersOf(acquired, { b: gate });
    const List = ({ shopId }: { readonly shopId: string }) => (
      <p>{useNode(Orders, { shopId }).result}</p>
    );
    let pick: (shopId: string) => void = () => undefined;
    const Picker = () => {
      const [shopId, setShopId] = useState("a");
      pick = setShopId;
      const deferred = useDeferredValue(shopId);
      return (
        <>
          {shopId}|
          <List shopId={deferred} />
        </>
      );
    };

    const view = await mount(runtime, <Picker />);
    expect(view.text()).toBe("a|orders of a");

    await settle(() => pick("b"));
    expect(view.text()).toBe("b|orders of a");

    await settle(() => release(gate));
    expect(view.text()).toBe("b|orders of b");
    expect(acquired).toEqual(["a", "b"]);
  });

  test("a form action calls an operation through runEffect and shows its outcome", async () => {
    const runtime = start();
    const gate = open();
    const Desk = deskOf([gate]);
    const Booking = () => {
      const desk = useHandle(Desk);
      const booked = useValue(useNode(Desk).result.booked);
      const [message, submit, pending] = useActionState(
        async (_previous: string, form: FormData) => {
          const outcome = await Frond.runEffect(desk.operations.book(Number(form.get("guests"))));
          switch (outcome._tag) {
            case "Success":
              return `booked ${outcome.value}`;
            case "Failure":
              return outcome.error._tag;
            default:
              return outcome._tag;
          }
        },
        "none"
      );
      return (
        <form action={submit}>
          <input name="guests" defaultValue="2" />
          <button type="submit" />
          <p>
            {pending ? "saving" : message}|{booked}
          </p>
        </form>
      );
    };

    const view = await mount(runtime, <Booking />);
    expect(view.text()).toBe("none|0");
    const form = view.container.querySelector("form");
    const input = view.container.querySelector("input");
    const button = view.container.querySelector("button");
    if (form === null || input === null || button === null) {
      throw new Error("the booking form did not render");
    }

    await settle(() => form.requestSubmit(button));
    expect(view.text()).toBe("saving|0");

    await settle(() => release(gate));
    expect(view.text()).toBe("booked 2|2");

    input.value = "9";
    await settle(() => form.requestSubmit(button));
    expect(view.text()).toBe("Full|2");
  });

  test("an optimistic value hands over to the node's value without showing the old one again", async () => {
    const runtime = start();
    const gate = open();
    const Desk = deskOf([gate]);
    const seen: Array<number> = [];
    let book: (guests: number) => void = () => undefined;
    const Booking = () => {
      const desk = useHandle(Desk);
      const booked = useValue(useNode(Desk).result.booked);
      const [shown, setShown] = useOptimistic(booked);
      const [, startTransition] = useTransition();
      book = (guests) =>
        startTransition(async () => {
          setShown(booked + guests);
          await Frond.runEffect(desk.operations.book(guests));
        });
      seen.push(shown);
      return <p>{shown}</p>;
    };

    const view = await mount(runtime, <Booking />);
    expect(view.text()).toBe("0");

    await settle(() => book(3));
    expect(view.text()).toBe("3");

    await settle(() => release(gate));
    expect(view.text()).toBe("3");
    expect(seen.filter((value, index) => index === 0 || seen[index - 1] !== value)).toEqual([0, 3]);
  });

  test("a hidden Activity pre-renders the read, so the node is Ready when shown", async () => {
    const runtime = start();
    const acquired: Array<string> = [];
    const Orders = ordersOf(acquired);
    const List = () => <p>{useNode(Orders, { shopId: "a" }).result}</p>;
    let reveal: () => void = () => undefined;
    const Toggle = () => {
      const [mode, setMode] = useState<"hidden" | "visible">("hidden");
      reveal = () => setMode("visible");
      return (
        <Activity mode={mode}>
          <Suspense fallback={<p>loading</p>}>
            <List />
          </Suspense>
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("");
    expect(acquired).toEqual(["a"]);

    await act(() => reveal());
    expect(view.text()).toBe("orders of a");
    expect(acquired).toEqual(["a"]);
  });
});
