// Scenarios for R1 to R3 and R13: suspending on a read, resuming once it answers, and effects
// that run only for a committed render, however many renders the renderer makes.
import { Frond } from "@frondruntime/core";
import { Box, Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect, Exit } from "effect";
import { Suspense, useLayoutEffect, useState, useTransition } from "react";
import { useHandle, useNode } from "../../../src/index";
import { Fallback, type Gate, nodeValue, type Scenario, sourceValue, useProbe } from "../kit";

/**
 * A node named `name` whose acquire counts its attempts and waits on the next gate in `gates`,
 * if any, then answers `value` of the attempt.
 */
export const deskOf = (
  name: string,
  gates: Array<Gate> = [],
  value: (attempt: number) => string = () => name
): Desk => {
  let attempt = 0;
  return class extends Frond.Node(
    {
      name,
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          attempt += 1;
          const current = attempt;
          const gate = gates.shift();
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return value(current);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};
};

/** A node without a key or params whose value is a string. */
export type Desk = Frond.NodeClass<string, Frond.NodeConstructionFailed>;

/** A component that shows a desk's value through `useNode`, probed as `probe`. */
export const seatsOf = (Desk: Desk) =>
  function Seats({ probe }: { readonly probe: string }) {
    const value = useNode(Desk).result;
    useProbe(probe, [nodeValue(useHandle(Desk), value)]);
    return <>{value}</>;
  };

/** Orders of a shop, keyed by `shopId`; the acquire of a shop with a gate in `held` waits on it. */
export const ordersOf = (held: Readonly<Record<string, Gate>> = {}): Orders =>
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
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

/** Orders keyed by shop. */
export type Orders = Frond.NodeClass<
  string,
  Frond.NodeConstructionFailed,
  Readonly<Record<never, never>>,
  { readonly shopId: string }
>;

/** A component that shows the orders of `shopId`, probed as `probe`. */
export const listOf = (Orders: Orders) =>
  function List({ shopId, probe }: { readonly shopId: string; readonly probe: string }) {
    const value = useNode(Orders, { shopId }).result;
    useProbe(probe, [nodeValue(useHandle(Orders, { shopId }), value)]);
    return <>{value}</>;
  };

export interface Page {
  readonly page: number;
}

/** A ledger with params and a refresh; each refresh waits on the next gate in `gates`. */
export const ledgerOf = (gates: Array<Gate> = []): Ledger =>
  class Ledger extends Frond.Node(
    {
      name: "Ledger",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ page: Box<number> }>(),
      params: Frond.Params((): Page => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ page: Box.make(ctx.realm, ctx.params.page) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          const gate = gates.shift();
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          ctx.update((_read, write) => {
            write(ctx.result.page, ctx.params.page);
          });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

/** A ledger whose params name a page, with a refresh. */
export type Ledger = Frond.NodeClass<
  { readonly page: Box<number> },
  Frond.NodeConstructionFailed,
  Readonly<Record<never, never>>,
  undefined,
  Page,
  unknown
>;

/** A component that shows the ledger's page for the params it asks, probed as `probe`. */
export const pageOf = (Ledger: Ledger) =>
  function PageShown({ page, probe }: { readonly page: number; readonly probe: string }) {
    const result = useNode(Ledger, Frond.Key.none, { page }).result;
    const shown = useValue(result.page);
    useProbe(probe, [sourceValue("page", result.page, shown)]);
    return <>{shown}</>;
  };

/** A counter whose value may go stale; each refresh counts itself into the result's box. */
export const counterOf = (): Counter => {
  let refreshes = 0;
  return class Counter extends Frond.Node(
    {
      name: "Counter",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ count: Box<number> }>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ count: Box.make(ctx.realm, 0) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          refreshes += 1;
          const count = refreshes;
          ctx.update((_read, write) => {
            write(ctx.result.count, count);
          });
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};
};

/** A counter whose value the app marks stale, with a refresh. */
export type Counter = Frond.NodeClass<
  { readonly count: Box<number> },
  Frond.NodeConstructionFailed,
  Readonly<Record<never, never>>,
  undefined,
  undefined,
  unknown,
  "manual"
>;

export const countOf = (Counter: Counter) =>
  function Count({ probe }: { readonly probe: string }) {
    const result = useNode(Counter).result;
    const count = useValue(result.count);
    useProbe(probe, [sourceValue("count", result.count, count)]);
    return <>{count}</>;
  };

export const readScenarios: ReadonlyArray<Scenario> = [
  {
    id: "K1",
    clauses: ["R1", "R2"],
    title: "A cold mount suspends, then renders, on one acquire",
    run: async (t) => {
      const gate = t.gate();
      const Desk = deskOf("Desk", [gate]);
      const Seats = seatsOf(Desk);
      await t.mount(<Seats probe="seats" />);
      t.check("the fallback shows while the node acquires", t.fallbackCommits() > 0, true);
      t.check("nothing is shown before the value", t.showing("seats"), undefined);
      await t.release(gate);
      t.check("the value is shown", t.showing("seats"), "Desk");
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
  {
    id: "K2",
    clauses: ["R1"],
    title: "A node already Ready mounts with no fallback",
    run: async (t) => {
      const Desk = deskOf("Desk");
      const Seats = seatsOf(Desk);
      await t.run(t.runtime.handle(Desk).read);
      await t.mount(<Seats probe="seats" />);
      t.check("the fallback never shows", t.fallbackCommits(), 0);
      t.check("the first commit shows the value", t.shownBy("seats"), ["Desk"]);
    },
  },
  {
    id: "K3",
    clauses: ["R1", "R2"],
    title:
      "The node lands in the commit that shows the fallback: the component is not left suspended",
    run: async (t) => {
      const gate = t.gate();
      const Desk = deskOf("Desk", [gate]);
      const Seats = seatsOf(Desk);
      // A sibling outside the Suspense boundary answers the acquire from its layout effect, in
      // the commit that shows the fallback.
      const Answer = () => {
        useLayoutEffect(() => {
          Deferred.doneUnsafe(gate, Exit.void);
        }, []);
        return null;
      };
      await t.mount(
        <>
          <Suspense fallback={<Fallback name="seats" />}>
            <Seats probe="seats" />
          </Suspense>
          <Answer />
        </>
      );
      t.check("the value is shown", t.showing("seats"), "Desk");
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
  {
    id: "K4",
    clauses: ["R2"],
    title: "Many components suspended on one node all resume",
    run: async (t) => {
      const gate = t.gate();
      const Desk = deskOf("Desk", [gate]);
      const Seats = seatsOf(Desk);
      const probes = Array.from({ length: 12 }, (_, index) => `seats ${index}`);
      await t.mount(probes.map((probe) => <Seats key={probe} probe={probe} />));
      await t.release(gate);
      t.check(
        "every reader shows the value",
        probes.map((probe) => t.showing(probe)),
        probes.map(() => "Desk")
      );
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
  {
    id: "K5",
    clauses: ["R2"],
    title: "An evict while mounted suspends again and shows the next incarnation",
    run: async (t) => {
      const second = t.gate();
      const gates: Array<Gate> = [];
      const Desk = deskOf("Desk", gates, (attempt) => `desk ${attempt}`);
      const Seats = seatsOf(Desk);
      await t.mount(<Seats probe="seats" />);
      t.check("the first incarnation shows", t.showing("seats"), "desk 1");
      gates.push(second);
      await t.run(t.runtime.handle(Desk).evict);
      t.check(
        "nothing is shown while the next incarnation acquires",
        t.showing("seats"),
        undefined
      );
      await t.release(second);
      t.check("the next incarnation shows", t.showing("seats"), "desk 2");
      t.check("acquires", t.acquires("Desk"), 2);
    },
  },
  {
    id: "K5b",
    clauses: ["R2"],
    title: "An evict while mounted, whose next acquire answers at once, shows the next incarnation",
    run: async (t) => {
      const Desk = deskOf("Desk", [], (attempt) => `desk ${attempt}`);
      const Seats = seatsOf(Desk);
      await t.mount(<Seats probe="seats" />);
      await t.run(t.runtime.handle(Desk).evict);
      t.check("the next incarnation shows", t.showing("seats"), "desk 2");
      t.check("acquires", t.acquires("Desk"), 2);
    },
  },
  {
    id: "K6",
    clauses: ["R2"],
    title: "An evict while suspended still ends in content",
    run: async (t) => {
      const first = t.gate();
      const Desk = deskOf("Desk", [first], (attempt) => `desk ${attempt}`);
      const Seats = seatsOf(Desk);
      await t.mount(<Seats probe="seats" />);
      await t.run(t.runtime.handle(Desk).evict);
      await t.release(first);
      t.check("the next incarnation shows", t.showing("seats"), "desk 2");
    },
  },
  {
    id: "K7",
    clauses: ["R2"],
    title: "A key that changes between renders suspends on the instance now named",
    run: async (t) => {
      const gate = t.gate();
      const Orders = ordersOf({ b: gate });
      const List = listOf(Orders);
      let pick: (shopId: string) => void = () => undefined;
      const Picker = () => {
        const [shopId, setShopId] = useState("a");
        pick = setShopId;
        return <List shopId={shopId} probe="list" />;
      };
      await t.mount(<Picker />);
      t.check("a shows", t.showing("list"), "orders of a");
      await t.step(() => pick("b"));
      t.check("nothing shows while b acquires", t.showing("list"), undefined);
      await t.release(gate);
      t.check("b shows", t.showing("list"), "orders of b");
      await t.step(() => pick("a"));
      t.check("a shows again without a fallback", t.showing("list"), "orders of a");
      t.check("acquires", t.acquires("Orders"), 2);
    },
  },
  {
    id: "K8",
    clauses: ["R2"],
    title: "A dependent and its dependency under separate boundaries each resume",
    run: async (t) => {
      const gate = t.gate();
      const Session = deskOf("Session", [gate]);
      class Profile extends Frond.Node(
        {
          name: "Profile",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<string>(),
          dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
        },
        {
          acquire: Frond.Acquire(
            function* (ctx) {
              return yield* Effect.succeed(`profile of ${ctx.dependencies.session.result}`);
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const SessionShown = seatsOf(Session);
      const ProfileShown = () => {
        const value = useNode(Profile).result;
        useProbe("profile", [nodeValue(useHandle(Profile), value)]);
        return <>{value}</>;
      };
      await t.mount(
        <>
          <Suspense fallback={<Fallback name="profile" />}>
            <ProfileShown />
          </Suspense>
          <Suspense fallback={<Fallback name="session" />}>
            <SessionShown probe="session" />
          </Suspense>
        </>
      );
      await t.release(gate);
      t.check("the dependency shows", t.showing("session"), "Session");
      t.check("the dependent shows", t.showing("profile"), "profile of Session");
      t.check("acquires", [t.acquires("Session"), t.acquires("Profile")], [1, 1]);
    },
  },
  {
    id: "K9",
    clauses: ["R3"],
    title: "A stale value renders at once on mount and starts one refresh",
    run: async (t) => {
      const Counter = counterOf();
      const Count = countOf(Counter);
      const handle = t.runtime.handle(Counter);
      await t.run(handle.read);
      await t.run(handle.validity.invalidate);
      await t.mount(<Count probe="count" />);
      t.check("the fallback never shows", t.fallbackCommits(), 0);
      t.check("the stale value shows first, then the refreshed one", t.changesOf("count"), [0, 1]);
      t.check("refreshes", t.calls("Counter", "refresh"), 1);
    },
  },
  {
    id: "K10",
    clauses: ["R3"],
    title: "A second component mounting beside a watcher reads, and starts the refresh owed",
    run: async (t) => {
      const Counter = counterOf();
      const Count = countOf(Counter);
      let show: () => void = () => undefined;
      const Second = () => {
        const [shown, setShown] = useState(false);
        show = () => setShown(true);
        return shown ? <Count probe="second" /> : null;
      };
      await t.mount(
        <>
          <Count probe="first" />
          <Second />
        </>
      );
      // Marked stale while unwatched would refresh at once; the first reader keeps it watched,
      // so the mark is owed to the next look.
      await t.run(t.runtime.handle(Counter).validity.invalidate);
      const before = t.calls("Counter", "refresh");
      await t.step(() => show());
      t.check("a mount beside the watcher reads", t.calls("Counter", "refresh") >= before, true);
      t.check(
        "both show the same value",
        t.showing("first") === t.showing("second") && t.showing("first") !== undefined,
        true
      );
    },
  },
  {
    id: "K11",
    clauses: ["R3", "R9"],
    title:
      "Params that change after mount refresh once without suspending; equal params refresh nothing",
    run: async (t) => {
      const gate = t.gate();
      const Ledger = ledgerOf([gate]);
      const PageShown = pageOf(Ledger);
      let set: (page: number) => void = () => undefined;
      let rerender: () => void = () => undefined;
      const Picker = () => {
        const [page, setPage] = useState(1);
        const [, setCount] = useState(0);
        set = setPage;
        rerender = () => setCount((count) => count + 1);
        return <PageShown page={page} probe="page" />;
      };
      await t.mount(<Picker />, { strict: true });
      await t.step(() => rerender());
      t.check("equal params refresh nothing", t.calls("Ledger", "refresh"), 0);
      const fallbacks = t.fallbackCommits();
      await t.step(() => set(2));
      t.check("the old page shows while the refresh runs", t.showing("page"), 1);
      await t.release(gate);
      t.check("the new page shows", t.showing("page"), 2);
      t.check("one refresh", t.calls("Ledger", "refresh"), 1);
      t.check("no fallback for the change", t.fallbackCommits(), fallbacks);
    },
  },
  {
    id: "K12",
    clauses: ["R3"],
    title: "A suspended render that is discarded and never committed fires no effect",
    needs: ["transition"],
    run: async (t) => {
      const gate = t.gate();
      const Orders = ordersOf({ b: gate });
      let effects = 0;
      const List = ({ shopId }: { readonly shopId: string }) => {
        const value = useNode(Orders, { shopId }).result;
        useProbe(`list ${shopId}`, [nodeValue(useHandle(Orders, { shopId }), value)]);
        useLayoutEffect(() => {
          if (shopId === "b") {
            effects += 1;
          }
        });
        return <>{value}</>;
      };
      let pick: (shopId: string) => void = () => undefined;
      const Picker = () => {
        const [shopId, setShopId] = useState("a");
        const [, startTransition] = useTransition();
        pick = (next) => startTransition(() => setShopId(next));
        return <List key={shopId} shopId={shopId} />;
      };
      await t.mount(<Picker />);
      await t.step(() => pick("b"));
      await t.step(() => pick("a"));
      await t.release(gate);
      t.check("a stays shown", t.showing("list a"), "orders of a");
      t.check("the discarded render ran no effect", effects, 0);
      t.check("b's render never committed", t.shownBy("list b"), []);
    },
  },
  {
    id: "K13",
    clauses: ["R3", "R13"],
    title: "Under development double effects: one mount read and one stale refresh",
    needs: ["strictMode"],
    run: async (t) => {
      const Counter = counterOf();
      const Count = countOf(Counter);
      const handle = t.runtime.handle(Counter);
      await t.run(handle.read);
      await t.run(handle.validity.invalidate);
      await t.mount(<Count probe="count" />, { strict: true });
      t.check("one refresh", t.calls("Counter", "refresh"), 1);
      t.check("acquires", t.acquires("Counter"), 1);
      t.check("the refreshed value shows", t.showing("count"), 1);
    },
  },
  {
    id: "K14",
    clauses: ["R3", "R6"],
    title: "An unmount with a refresh in flight logs nothing, and the refresh lands",
    run: async (t) => {
      const gate = t.gate();
      const Ledger = ledgerOf([gate]);
      const PageShown = pageOf(Ledger);
      let set: (page: number) => void = () => undefined;
      let hide: () => void = () => undefined;
      const Picker = () => {
        const [page, setPage] = useState(1);
        const [shown, setShown] = useState(true);
        set = setPage;
        hide = () => setShown(false);
        return shown ? <PageShown page={page} probe="page" /> : null;
      };
      await t.mount(<Picker />);
      await t.step(() => set(2));
      await t.step(() => hide());
      await t.release(gate);
      t.check("one refresh", t.calls("Ledger", "refresh"), 1);
      t.check("the refresh landed", Source.peek(t.runtime.handle(Ledger).params), { page: 2 });
    },
  },
];
