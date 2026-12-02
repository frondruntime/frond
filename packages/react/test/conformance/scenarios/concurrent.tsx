// Scenarios for R10 to R12: transitions and deferred values keep committed content, a hidden
// `Activity` pre-renders without effects, and an action awaits the operation it calls.
import { Frond } from "@frondruntime/core";
import { Box, Realm, Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect } from "effect";
import {
  Activity,
  Suspense,
  startTransition,
  useActionState,
  useDeferredValue,
  useOptimistic,
  useState,
  useTransition,
} from "react";
import { Preload, useHandle, useNode } from "../../../src/index";
import { Fallback, type Gate, type Scenario, sourceValue, useProbe } from "../kit";
import { deskOf, ledgerOf, listOf, ordersOf, pageOf, seatsOf } from "./reads";

/** A picker that changes the shop it lists inside a transition, probed as `list`. */
const transitionPicker = (List: ReturnType<typeof listOf>) => {
  let pick: (shopId: string) => void = () => undefined;
  let pending = false;
  const Picker = () => {
    const [shopId, setShopId] = useState("a");
    const [isPending, startPick] = useTransition();
    pending = isPending;
    pick = (next) => startPick(() => setShopId(next));
    return <List shopId={shopId} probe="list" />;
  };
  return { Picker, pick: (shopId: string) => pick(shopId), pending: () => pending };
};

/** A desk of four seats whose `book` operation waits on the next gate in `gates`. */
const bookingDeskOf = (gates: Array<Gate>) =>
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
              return yield* Effect.fail({ _tag: "Full" as const });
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

export const concurrentScenarios: ReadonlyArray<Scenario> = [
  {
    id: "K31",
    clauses: ["R10"],
    title: "A key changed in a transition keeps the shown value until the new one is ready",
    needs: ["transition"],
    run: async (t) => {
      const gate = t.gate();
      const picker = transitionPicker(listOf(ordersOf({ b: gate })));
      await t.mount(<picker.Picker />);
      const fallbacks = t.fallbackCommits();
      await t.step(() => picker.pick("b"));
      t.check("a stays shown", t.showing("list"), "orders of a");
      await t.release(gate);
      t.check("b shows", t.showing("list"), "orders of b");
      t.check("no fallback for the change", t.fallbackCommits(), fallbacks);
    },
  },
  {
    id: "K32",
    clauses: ["R10"],
    title: "A deferred key keeps the shown value while the new key acquires",
    needs: ["deferredValue"],
    run: async (t) => {
      const gate = t.gate();
      const List = listOf(ordersOf({ b: gate }));
      let pick: (shopId: string) => void = () => undefined;
      const Picker = () => {
        const [shopId, setShopId] = useState("a");
        pick = setShopId;
        return <List shopId={useDeferredValue(shopId)} probe="list" />;
      };
      await t.mount(<Picker />);
      const fallbacks = t.fallbackCommits();
      await t.step(() => pick("b"));
      t.check("a stays shown", t.showing("list"), "orders of a");
      await t.release(gate);
      t.check("b shows", t.showing("list"), "orders of b");
      t.check("no fallback for the change", t.fallbackCommits(), fallbacks);
    },
  },
  {
    id: "K33",
    clauses: ["R10"],
    title: "Transitions A to B to C in quick succession end on C, with B left warm",
    needs: ["transition"],
    run: async (t) => {
      const b = t.gate();
      const c = t.gate();
      const Orders = ordersOf({ b, c });
      const picker = transitionPicker(listOf(Orders));
      await t.mount(<picker.Picker />);
      await t.step(() => picker.pick("b"));
      await t.step(() => picker.pick("c"));
      await t.release(c);
      t.check("c shows", t.showing("list"), "orders of c");
      await t.release(b);
      t.check("c stays shown", t.showing("list"), "orders of c");
      t.check(
        "b is warm",
        Source.peek(t.runtime.handle(Orders, { shopId: "b" }).state)._tag,
        "Ready"
      );
      t.check("b never showed", t.shownBy("list").includes("orders of b"), false);
    },
  },
  {
    id: "K34",
    clauses: ["R10", "R3"],
    title: "Params changed in a transition refresh once with no fallback",
    needs: ["transition"],
    run: async (t) => {
      const gate = t.gate();
      const PageShown = pageOf(ledgerOf([gate]));
      let set: (page: number) => void = () => undefined;
      const Picker = () => {
        const [page, setPage] = useState(1);
        const [, startSet] = useTransition();
        set = (next) => startSet(() => setPage(next));
        return <PageShown page={page} probe="page" />;
      };
      await t.mount(<Picker />);
      const fallbacks = t.fallbackCommits();
      await t.step(() => set(2));
      await t.release(gate);
      t.check("the new page shows", t.showing("page"), 2);
      t.check("one refresh", t.calls("Ledger", "refresh"), 1);
      t.check("no fallback for the change", t.fallbackCommits(), fallbacks);
    },
  },
  {
    id: "K35",
    clauses: ["R11"],
    title: "A hidden pre-render starts the read, so the node is Ready when shown",
    needs: ["activity"],
    run: async (t) => {
      const Desk = deskOf("Desk");
      const Seats = seatsOf(Desk);
      let reveal: () => void = () => undefined;
      const Toggle = () => {
        const [mode, setMode] = useState<"hidden" | "visible">("hidden");
        reveal = () => setMode("visible");
        return (
          <Activity mode={mode}>
            <Suspense fallback={<Fallback name="hidden" />}>
              <Seats probe="seats" />
            </Suspense>
          </Activity>
        );
      };
      await t.mount(<Toggle />);
      t.check("the hidden pre-render acquired", t.acquires("Desk"), 1);
      t.check("nothing committed while hidden", t.showing("seats"), undefined);
      await t.step(() => reveal());
      t.check("the value shows at once", t.changesOf("seats"), ["Desk"]);
      t.check("no fallback", t.fallbackCommits("hidden"), 0);
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
  {
    id: "K36",
    clauses: ["R11"],
    title: "Hidden while Pending, shown after Ready: no fallback",
    needs: ["activity"],
    run: async (t) => {
      const gate = t.gate();
      const Seats = seatsOf(deskOf("Desk", [gate]));
      let reveal: () => void = () => undefined;
      const Toggle = () => {
        const [mode, setMode] = useState<"hidden" | "visible">("hidden");
        reveal = () => setMode("visible");
        return (
          <Activity mode={mode}>
            <Suspense fallback={<Fallback name="hidden" />}>
              <Seats probe="seats" />
            </Suspense>
          </Activity>
        );
      };
      await t.mount(<Toggle />);
      await t.release(gate);
      await t.step(() => reveal());
      t.check("the value shows", t.showing("seats"), "Desk");
      t.check("no fallback", t.fallbackCommits("hidden"), 0);
    },
  },
  {
    id: "K37",
    clauses: ["R11", "R2"],
    title: "Evicted while hidden, then shown: content from the new incarnation",
    needs: ["activity"],
    run: async (t) => {
      const Desk = deskOf("Desk", [], (attempt) => `desk ${attempt}`);
      const Seats = seatsOf(Desk);
      let setMode: (mode: "hidden" | "visible") => void = () => undefined;
      const Toggle = () => {
        const [mode, set] = useState<"hidden" | "visible">("visible");
        setMode = set;
        return (
          <Activity mode={mode}>
            <Suspense fallback={<Fallback name="hidden" />}>
              <Seats probe="seats" />
            </Suspense>
          </Activity>
        );
      };
      await t.mount(<Toggle />);
      t.check("the first incarnation shows", t.showing("seats"), "desk 1");
      await t.step(() => setMode("hidden"));
      await t.run(t.runtime.handle(Desk).evict);
      await t.step(() => setMode("visible"));
      t.check("the next incarnation shows", t.showing("seats"), "desk 2");
    },
  },
  {
    id: "K39",
    clauses: ["R11"],
    title: "Preload under a hidden Activity reads its layers in turn, so the children show at once",
    needs: ["activity"],
    run: async (t) => {
      const Session = deskOf("Session");
      const Settings = deskOf("Settings");
      let reveal: () => void = () => undefined;
      const Shown = () => {
        const value = useNode(Settings).result;
        useProbe("settings", [
          sourceValue("value", useHandle(Settings).state, Source.peek(useHandle(Settings).state)),
        ]);
        return <>{value}</>;
      };
      const Toggle = () => {
        const [mode, setMode] = useState<"hidden" | "visible">("hidden");
        reveal = () => setMode("visible");
        return (
          <Activity mode={mode}>
            <Suspense fallback={<Fallback name="hidden" />}>
              <Preload nodes={[{ session: [Session] }, { settings: [Settings] }]}>
                <Shown />
              </Preload>
            </Suspense>
          </Activity>
        );
      };
      await t.mount(<Toggle />);
      t.check(
        "both layers acquired while hidden",
        [t.acquires("Session"), t.acquires("Settings")],
        [1, 1]
      );
      await t.step(() => reveal());
      t.check("no fallback", t.fallbackCommits("hidden"), 0);
      t.check("the children show", t.recorder.live.has("settings"), true);
    },
  },
  {
    id: "K40",
    clauses: ["R12"],
    title: "An action calls an operation through runEffect and shows its outcome",
    needs: ["actionState"],
    run: async (t) => {
      const gate = t.gate();
      const Desk = bookingDeskOf([gate]);
      let submit: (guests: number) => void = () => undefined;
      const Booking = () => {
        const desk = useHandle(Desk);
        const result = useNode(Desk).result;
        const booked = useValue(result.booked);
        const [message, dispatch, pending] = useActionState(
          async (_previous: string, guests: number) => {
            const outcome = await Frond.runEffect(desk.operations.book(guests));
            return outcome._tag === "Success" ? `booked ${outcome.value}` : outcome._tag;
          },
          "none"
        );
        submit = (guests) => startTransition(() => dispatch(guests));
        useProbe("booking", [sourceValue("booked", result.booked, booked)]);
        return <>{`${pending ? "saving" : message}|${booked}`}</>;
      };
      const root = await t.mount(<Booking />);
      await t.step(() => submit(2));
      t.check("the action waits on the operation", root.text().startsWith("saving"), true);
      await t.release(gate);
      t.check("the outcome shows", root.text(), "booked 2|2");
      await t.step(() => submit(9));
      t.check("a failure shows", root.text(), "Failure|2");
    },
  },
  {
    id: "K41",
    clauses: ["R12"],
    title: "An optimistic value hands over to the node's value without showing the old one",
    needs: ["optimistic", "transition"],
    run: async (t) => {
      const gate = t.gate();
      const Desk = bookingDeskOf([gate]);
      const seen: Array<number> = [];
      let book: (guests: number) => void = () => undefined;
      const Booking = () => {
        const desk = useHandle(Desk);
        const booked = useValue(useNode(Desk).result.booked);
        const [shown, setShown] = useOptimistic(booked);
        const [, startBook] = useTransition();
        book = (guests) =>
          startBook(async () => {
            setShown(booked + guests);
            await Frond.runEffect(desk.operations.book(guests));
          });
        useProbe("booking", []);
        seen.push(shown);
        return <>{shown}</>;
      };
      await t.mount(<Booking />);
      await t.step(() => book(3));
      await t.release(gate);
      t.check(
        "shown values in order",
        seen.filter((value, index) => index === 0 || seen[index - 1] !== value),
        [0, 3]
      );
    },
  },
];
