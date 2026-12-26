// Scenarios for R4 to R6: what sorus-react's `useSyncExternalStore` subscription needs. A commit
// shows one snapshot of the store, a write after a commit renders again, and an unmount ends the
// subscription. The kit's V2 check compares every probe with the store at its commit and once
// the commit ends, so each scenario here only sets up the writes.
import { Frond } from "@frondruntime/core";
import { Box, Realm, Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect } from "effect";
import { useState, useTransition } from "react";
import { useHandle, useNode } from "../../../src/index";
import { type Gate, type Scenario, sourceValue, useProbe } from "../kit";
import { deskOf, ledgerOf, seatsOf } from "./reads";

/** A cart keyed by `cartId` whose result holds a count box; the acquire of a gated cart waits. */
const cartOf = (held: Readonly<Record<string, Gate>> = {}) =>
  class Cart extends Frond.Node(
    {
      name: "Cart",
      key: Frond.Key.structure<string>(),
      result: Frond.Result.type<{ count: Box<number> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const gate = held[ctx.key];
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return { count: Box.make(ctx.realm, 0) };
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

type Cart = ReturnType<typeof cartOf>;

const itemsOf = (Cart: Cart) =>
  function Items({ cartId, probe }: { readonly cartId: string; readonly probe: string }) {
    const result = useNode(Cart, cartId).result;
    const count = useValue(result.count);
    useProbe(probe, [sourceValue("count", result.count, count)]);
    return <>{count}</>;
  };

/** Burns about `ms` of the render's time, so a long tree gives the renderer reason to yield. */
const burn = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Busy on purpose: the render is slow.
  }
};

export const storeScenarios: ReadonlyArray<Scenario> = [
  {
    id: "K15",
    clauses: ["R4"],
    title: "A long render of many readers with a write in the middle commits one snapshot",
    needs: ["transition", "timeSlicing"],
    run: async (t) => {
      const Cart = cartOf();
      await t.run(t.runtime.handle(Cart, "a").read);
      const Slow = ({ index }: { readonly index: number }) => {
        const result = useNode(Cart, "a").result;
        const count = useValue(result.count);
        burn(1);
        useProbe(`slow ${index}`, [sourceValue("count", result.count, count)]);
        return <>{count}</>;
      };
      const readers = Array.from({ length: 200 }, (_, index) => index);
      let show: () => void = () => undefined;
      const List = () => {
        const [shown, setShown] = useState(false);
        const [, startTransition] = useTransition();
        show = () => startTransition(() => setShown(true));
        return shown ? readers.map((index) => <Slow key={`slow ${index}`} index={index} />) : null;
      };
      await t.mount(<List />);
      const result = t.valueOf(t.runtime.handle(Cart, "a"));
      await t.step(async () => {
        show();
        // Lands while the 200 ms transition render is under way.
        await new Promise((resolve) => setTimeout(resolve, 30));
        Realm.update(t.realm, (_read, write) => write(result.count, 1));
      });
      await t.wait(400);
      t.check("every reader shows the write", t.showing("slow 199"), 1);
    },
  },
  {
    id: "K16",
    clauses: ["R4", "R10"],
    title:
      "An urgent write lands while a transition is pending on the same tree: each commit is one snapshot",
    needs: ["transition"],
    run: async (t) => {
      const gate = t.gate();
      const Cart = cartOf({ b: gate });
      const Items = itemsOf(Cart);
      let pick: (cartId: string) => void = () => undefined;
      const Picker = () => {
        const [cartId, setCartId] = useState("a");
        const [, startTransition] = useTransition();
        pick = (next) => startTransition(() => setCartId(next));
        return <Items cartId={cartId} probe="picked" />;
      };
      await t.mount(
        <>
          <Picker />
          <Items cartId="a" probe="beside" />
        </>
      );
      await t.step(() => pick("b"));
      const a = t.valueOf(t.runtime.handle(Cart, "a"));
      await t.step(() => Realm.update(t.realm, (_read, write) => write(a.count, 5)));
      t.check(
        "both readers of a show the write",
        [t.showing("picked"), t.showing("beside")],
        [5, 5]
      );
      await t.release(gate);
      t.check("the transition lands on b", t.showing("picked"), 0);
    },
  },
  {
    id: "K17",
    clauses: ["R4"],
    title: "A value, busy and landedAt read by one component agree across a refresh",
    run: async (t) => {
      const gate = t.gate();
      const Ledger = ledgerOf([gate]);
      const Status = () => {
        const handle = useHandle(Ledger);
        const result = useNode(Ledger, Frond.Key.none, Frond.Params.keep).result;
        const page = useValue(result.page);
        const busy = useValue(handle.busy);
        const landedAt = useValue(handle.landedAt);
        useProbe("status", [
          sourceValue("page", result.page, page),
          sourceValue("busy", handle.busy, busy),
          sourceValue("landedAt", handle.landedAt, landedAt),
        ]);
        return <>{`${page} ${busy}`}</>;
      };
      await t.mount(<Status />);
      const handle = t.runtime.handle(Ledger);
      if (handle.refresh === undefined) {
        throw new Error("the ledger declares a refresh");
      }
      await t.fork(handle.refresh({ page: 2 }));
      t.check("busy shows while the refresh runs", Source.peek(handle.busy), true);
      await t.release(gate);
      t.check("the refreshed page shows", t.showing("status"), 2);
    },
  },
  {
    id: "K18",
    clauses: ["R4"],
    title: "An operation stages writes to two boxes: every commit shows both or neither",
    run: async (t) => {
      const gate = t.gate();
      class Transfer extends Frond.Node(
        {
          name: "Transfer",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<{ from: Box<number>; to: Box<number> }>(),
        },
        {
          acquire: Frond.Acquire(
            function* (ctx) {
              return yield* Effect.succeed({
                from: Box.make(ctx.realm, 10),
                to: Box.make(ctx.realm, 0),
              });
            },
            { timeout: "unbounded" }
          ),
          operations: {
            move: Frond.Operation(
              function* (ctx, amount: number) {
                return yield* Frond.Journal.stage((stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (read, write) => {
                      write(ctx.result.from, read(ctx.result.from) - amount);
                    });
                    yield* Deferred.await(gate);
                    yield* Frond.Journal.update(stage, (read, write) => {
                      write(ctx.result.to, read(ctx.result.to) + amount);
                    });
                  })
                );
              },
              { timeout: "unbounded", admission: "queue" }
            ),
          },
        }
      ) {}
      const pairs: Array<string> = [];
      const Balance = () => {
        const result = useNode(Transfer).result;
        const from = useValue(result.from);
        const to = useValue(result.to);
        useProbe("balance", [
          sourceValue("from", result.from, from),
          sourceValue("to", result.to, to),
        ]);
        pairs.push(`${from}/${to}`);
        return <>{`${from}/${to}`}</>;
      };
      await t.mount(<Balance />);
      await t.fork(t.runtime.handle(Transfer).operations.move(4));
      await t.release(gate);
      t.check("the total holds in every render", [...new Set(pairs)], ["10/0", "6/4"]);
      t.check(
        "the move landed",
        t.recorder.live.get("balance")?.shown.map((entry) => entry.shown),
        [6, 4]
      );
    },
  },
  {
    id: "K19",
    clauses: ["R4", "R2"],
    title: "An evict while the node acquires: no commit shows the ended incarnation's late result",
    run: async (t) => {
      const first = t.gate();
      const second = t.gate();
      const Desk = deskOf("Desk", [first, second], (attempt) => `desk ${attempt}`);
      const Seats = seatsOf(Desk);
      await t.mount(<Seats probe="seats" />);
      await t.run(t.runtime.handle(Desk).evict);
      await t.release(first);
      t.check("the ended incarnation never shows", t.showing("seats"), undefined);
      await t.release(second);
      t.check("only the next incarnation ever showed", t.shownBy("seats"), ["desk 2"]);
    },
  },
  {
    id: "K20",
    clauses: ["R5"],
    title: "A write storm from a live body ends with every reader showing the handle's value",
    run: async (t) => {
      const gate = t.gate();
      class Feed extends Frond.Node(
        {
          name: "Feed",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<{ last: Box<number> }>(),
        },
        {
          acquire: Frond.Acquire(
            function* (ctx) {
              return yield* Effect.succeed({ last: Box.make(ctx.realm, 0) });
            },
            { timeout: "unbounded" }
          ),
          live: Frond.Live(function* (ctx) {
            yield* Deferred.await(gate);
            for (let index = 1; index <= 300; index += 1) {
              Realm.update(ctx.realm, (_read, write) => write(ctx.result.last, index));
              if (index % 7 === 0) {
                yield* Effect.yieldNow;
              }
            }
          }),
        }
      ) {}
      const Last = ({ probe }: { readonly probe: string }) => {
        const result = useNode(Feed).result;
        const last = useValue(result.last);
        useProbe(probe, [sourceValue("last", result.last, last)]);
        return <>{last}</>;
      };
      const probes = ["one", "two", "three", "four", "five"];
      await t.mount(probes.map((probe) => <Last key={probe} probe={probe} />));
      await t.release(gate);
      t.check(
        "every reader shows the last write",
        probes.map((probe) => t.showing(probe)),
        probes.map(() => 300)
      );
    },
  },
  {
    id: "K21",
    clauses: ["R5"],
    title: "Two roots on one runtime both follow one node",
    needs: ["multipleRoots"],
    run: async (t) => {
      const Cart = cartOf();
      const Items = itemsOf(Cart);
      await t.mount(<Items cartId="a" probe="first root" />);
      await t.mount(<Items cartId="a" probe="second root" />);
      const result = t.valueOf(t.runtime.handle(Cart, "a"));
      await t.step(() => Realm.update(t.realm, (_read, write) => write(result.count, 3)));
      t.check(
        "both roots show the write",
        [t.showing("first root"), t.showing("second root")],
        [3, 3]
      );
      t.check("acquires", t.acquires("Cart"), 1);
    },
  },
  {
    id: "K22",
    clauses: ["R6"],
    title: "After an unmount no reader of the node is left observing it",
    run: async (t) => {
      const Desk = deskOf("Desk");
      const Seats = seatsOf(Desk);
      let hide: () => void = () => undefined;
      const Toggle = () => {
        const [shown, setShown] = useState(true);
        hide = () => setShown(false);
        return shown ? (
          <>
            <Seats probe="one" />
            <Seats probe="two" />
          </>
        ) : null;
      };
      await t.mount(<Toggle />);
      const handle = t.runtime.handle(Desk);
      t.check(
        "mounted readers observe the state",
        Source.inspect(handle.state).observers > 0,
        true
      );
      await t.step(() => hide());
      t.check("no observer is left", Source.inspect(handle.state).observers, 0);
      t.check("the node stays Ready", Source.peek(handle.state)._tag, "Ready");
    },
  },
  {
    id: "K23",
    clauses: ["R6", "R13"],
    title: "Ten fast remounts through a parent key flip leave one subscription and one acquire",
    run: async (t) => {
      const Desk = deskOf("Desk");
      const Seats = seatsOf(Desk);
      let flip: () => void = () => undefined;
      const Parent = () => {
        const [generation, setGeneration] = useState(0);
        flip = () => setGeneration((value) => value + 1);
        return <Seats key={generation} probe="seats" />;
      };
      await t.mount(<Parent />);
      const handle = t.runtime.handle(Desk);
      const mounted = Source.inspect(handle.state).observers;
      for (let index = 0; index < 10; index += 1) {
        await t.step(() => flip());
      }
      t.check("observers after ten remounts", Source.inspect(handle.state).observers, mounted);
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
];
