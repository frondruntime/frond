import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Box, Source } from "@frondruntime/sorus";
import { useValue, useValues } from "@frondruntime/sorus-react";
import { Deferred, Effect } from "effect";
import { Activity, act, StrictMode, useState, useTransition } from "react";
import { useNodes } from "../src/index";
import { guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

interface Page {
  readonly page: number;
}

/**
 * A shop's orders, fetched for a page. Each acquire and each refresh body logs the shop and the
 * page it runs with, then waits on the shop's gate in `gates`, if any.
 */
const ordersOf = (
  log: Array<string>,
  gates: Partial<Record<string, Deferred.Deferred<void>>> = {}
) =>
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<{ page: Box<string> }>(),
      params: Frond.Params((): Page => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          log.push(`acquire ${ctx.key.shopId}:${ctx.params.page}`);
          const gate = gates[ctx.key.shopId];
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return { page: Box.make(ctx.realm, `${ctx.key.shopId}:${ctx.params.page}`) };
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          log.push(`refresh ${ctx.key.shopId}:${ctx.params.page}`);
          yield* Effect.void;
          ctx.update((_read, write) => {
            write(ctx.result.page, `${ctx.key.shopId}:${ctx.params.page}`);
          });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

/** A node without a key, whose acquire logs its name and waits on `gate`, if any. */
const deskOf = (log: Array<string>, gate?: Deferred.Deferred<void>) =>
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ seats: number }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          log.push("acquire desk");
          if (gate !== undefined) {
            yield* Deferred.await(gate);
          }
          return { seats: 4 };
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

describe("useNodes", () => {
  test("starts every entry's acquire before any answers, and renders once all are ready", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const orders = open();
    const desk = open();
    const Orders = ordersOf(log, { a: orders });
    const Desk = deskOf(log, desk);
    const Board = () => {
      const nodes = useNodes({
        orders: [Orders, { shopId: "a" }, { page: 2 }],
        desk: [Desk],
      });
      return <p>{`${useValue(nodes.orders.result.page)} ${nodes.desk.result.seats}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("loading");
    expect(log).toEqual(["acquire a:2", "acquire desk"]);

    await settle(() => {
      release(desk);
      release(orders);
    });
    expect(view.text()).toBe("a:2 4");
    expect(log).toEqual(["acquire a:2", "acquire desk"]);
  });

  test("entries that answer one at a time, in either order, render once both are ready", async () => {
    for (const first of ["desk", "orders"] as const) {
      const runtime = start();
      const log: Array<string> = [];
      const orders = open();
      const desk = open();
      const Orders = ordersOf(log, { a: orders });
      const Desk = deskOf(log, desk);
      const Board = () => {
        const nodes = useNodes({
          orders: [Orders, { shopId: "a" }, Frond.Params.keep],
          desk: [Desk],
        });
        return <p>{`${useValue(nodes.orders.result.page)} ${nodes.desk.result.seats}`}</p>;
      };

      const view = await mount(runtime, <Board />);
      await settle(() => release(first === "desk" ? desk : orders));
      expect(view.text()).toBe("loading");

      await settle(() => release(first === "desk" ? orders : desk));
      expect(view.text()).toBe("a:1 4");
      expect(log).toEqual(["acquire a:1", "acquire desk"]);
    }
  });

  test("keys changed in a transition keep the values shown until every new node is ready", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const shopB = open();
    const shopBx = open();
    const Orders = ordersOf(log, { b: shopB, bx: shopBx });
    let pick: (shopId: string) => void = () => undefined;
    const Board = () => {
      const [shopId, setShopId] = useState("a");
      const [pending, startTransition] = useTransition();
      pick = (next) => startTransition(() => setShopId(next));
      const { near, far } = useNodes({
        near: [Orders, { shopId }, Frond.Params.keep],
        far: [Orders, { shopId: `${shopId}x` }, Frond.Params.keep],
      });
      return (
        <p>{`${pending ? "pending|" : ""}${useValue(near.result.page)} ${useValue(far.result.page)}`}</p>
      );
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("a:1 ax:1");

    await settle(() => pick("b"));
    expect(view.text()).toBe("pending|a:1 ax:1");

    await settle(() => release(shopBx));
    expect(view.text()).toBe("pending|a:1 ax:1");

    await settle(() => release(shopB));
    expect(view.text()).toBe("b:1 bx:1");
    expect(log).toEqual(["acquire a:1", "acquire ax:1", "acquire b:1", "acquire bx:1"]);
  });

  test("StrictMode's double render and two components share one acquire per node", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const Desk = deskOf(log);
    const Board = () => {
      const { orders, desk } = useNodes({
        orders: [Orders, { shopId: "a" }, Frond.Params.keep],
        desk: [Desk],
      });
      return <p>{`${useValue(orders.result.page)} ${desk.result.seats};`}</p>;
    };

    const view = await mount(
      runtime,
      <StrictMode>
        <Board />
        <Board />
      </StrictMode>
    );
    expect(view.text()).toBe("a:1 4;a:1 4;");
    expect(log).toEqual(["acquire a:1", "acquire desk"]);
  });

  test("an entry that is Ready next to one that is Idle acquires only the Idle one", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const Desk = deskOf(log);
    await act(() => Effect.runPromise(runtime.handle(Desk).read));
    const Board = () => {
      const { orders, desk } = useNodes({
        desk: [Desk],
        orders: [Orders, { shopId: "a" }, Frond.Params.keep],
      });
      return <p>{`${useValue(orders.result.page)} ${desk.result.seats}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("a:1 4");
    expect(log).toEqual(["acquire desk", "acquire a:1"]);
  });

  test("a Failed entry reaches the boundary while another entry still acquires", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Desk = deskOf(log, open());
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("closed" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Board = () => {
      const { desk, ledger } = useNodes({ desk: [Desk], ledger: [Ledger] });
      return <p>{`${desk.result.seats} ${ledger}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Failure", error: "closed" }]);
  });

  test("an entry that fails after the render waited reaches the boundary while another acquires", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Desk = deskOf(log, open());
    const closing = open();
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(closing);
            return yield* Effect.fail("closed" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Board = () => {
      const { desk, ledger } = useNodes({ desk: [Desk], ledger: [Ledger] });
      return <p>{`${desk.result.seats} ${ledger}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("loading");

    await settle(() => release(closing));
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Failure", error: "closed" }]);
  });

  test("when several entries failed, the first in the map reaches the boundary", async () => {
    const runtime = start();
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("closed" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Till extends Frond.Node(
      {
        name: "Till",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die("till wiring");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await act(() =>
      Effect.runPromise(
        Effect.all([
          Effect.exit(runtime.handle(Ledger).read),
          Effect.exit(runtime.handle(Till).read),
        ])
      )
    );
    const Board = () => {
      const { till, ledger } = useNodes({ till: [Till], ledger: [Ledger] });
      return <p>{`${till} ${ledger}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Defect", defect: "till wiring" }]);
  });

  test("an entry whose key changes suspends on the instance it now names and keeps the others", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const gate = open();
    const Orders = ordersOf(log, { b: gate });
    const Desk = deskOf(log);
    let pick: (shopId: string) => void = () => undefined;
    const Board = () => {
      const [shopId, setShopId] = useState("a");
      pick = setShopId;
      const { orders, desk } = useNodes({
        orders: [Orders, { shopId }, Frond.Params.keep],
        desk: [Desk],
      });
      return <p>{`${useValue(orders.result.page)} ${desk.result.seats}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("a:1 4");

    await settle(() => pick("b"));
    expect(view.text()).toBe("loading");

    await settle(() => release(gate));
    expect(view.text()).toBe("b:1 4");
    expect(log).toEqual(["acquire a:1", "acquire desk", "acquire b:1"]);
  });

  test("a key set that changes between renders reaches the boundary as a TypeError", async () => {
    const runtime = start();
    const Desk = deskOf([]);
    const Orders = ordersOf([]);
    let widen: () => void = () => undefined;
    const Board = () => {
      const [wide, setWide] = useState(false);
      widen = () => setWide(true);
      const nodes = useNodes(
        wide
          ? { desk: [Desk], orders: [Orders, { shopId: "a" }, Frond.Params.keep] }
          : { desk: [Desk] }
      );
      return <p>{nodes.desk.result.seats}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("4");

    await settle(() => widen());
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([expect.any(TypeError)]);
  });

  test("a hidden Activity pre-renders every entry's read, so all are Ready when shown", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const Desk = deskOf(log);
    const Board = () => {
      const { orders, desk } = useNodes({
        orders: [Orders, { shopId: "a" }, Frond.Params.keep],
        desk: [Desk],
      });
      return <p>{`${useValue(orders.result.page)} ${desk.result.seats}`}</p>;
    };
    let reveal: () => void = () => undefined;
    const Toggle = () => {
      const [mode, setMode] = useState<"hidden" | "visible">("hidden");
      reveal = () => setMode("visible");
      return (
        <Activity mode={mode}>
          <Board />
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("");
    expect(log).toEqual(["acquire a:1", "acquire desk"]);

    await act(() => reveal());
    expect(view.text()).toBe("a:1 4");
    expect(log).toEqual(["acquire a:1", "acquire desk"]);
  });
});

describe("useNodes with params", () => {
  test("params that change refresh their entry once, without suspending, and no other entry", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    let set: (page: Page) => void = () => undefined;
    const Board = () => {
      const [page, setPage] = useState<Page>({ page: 1 });
      set = setPage;
      const { north, south } = useNodes({
        north: [Orders, { shopId: "north" }, page],
        south: [Orders, { shopId: "south" }, { page: 1 }],
      });
      return <p>{`${useValue(north.result.page)} ${useValue(south.result.page)}`}</p>;
    };

    const view = await mount(
      runtime,
      <StrictMode>
        <Board />
      </StrictMode>
    );
    expect(view.text()).toBe("north:1 south:1");

    await settle(() => set({ page: 2 }));
    expect(view.text()).toBe("north:2 south:1");
    expect(log).toEqual(["acquire north:1", "acquire south:1", "refresh north:2"]);
  });

  test("an entry whose params did not change does not ask again after another refresh moved them", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    let set: (page: Page) => void = () => undefined;
    const Board = () => {
      const [page, setPage] = useState<Page>({ page: 1 });
      set = setPage;
      const { north, south } = useNodes({
        north: [Orders, { shopId: "north" }, page],
        south: [Orders, { shopId: "south" }, { page: 1 }],
      });
      return <p>{`${useValue(north.result.page)} ${useValue(south.result.page)}`}</p>;
    };

    const view = await mount(runtime, <Board />);
    await act(() =>
      Effect.runPromise(runtime.handle(Orders, { shopId: "south" }).refresh({ page: 5 }))
    );
    await settle(() => set({ page: 2 }));
    expect(view.text()).toBe("north:2 south:5");
    expect(log).toEqual([
      "acquire north:1",
      "acquire south:1",
      "refresh south:5",
      "refresh north:2",
    ]);
  });

  test("params ask again once shown from a hidden Activity, after another refresh moved the node's", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const Board = () => {
      const { north } = useNodes({ north: [Orders, { shopId: "north" }, { page: 2 }] });
      return <p>{useValue(north.result.page)}</p>;
    };
    let show: (mode: "visible" | "hidden") => void = () => undefined;
    const Toggle = () => {
      const [mode, setMode] = useState<"visible" | "hidden">("visible");
      show = setMode;
      return (
        <Activity mode={mode}>
          <Board />
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("north:2");
    await settle(() => show("hidden"));
    await act(() =>
      Effect.runPromise(runtime.handle(Orders, { shopId: "north" }).refresh({ page: 3 }))
    );
    await settle(() => show("visible"));
    expect(view.text()).toBe("north:2");
    expect(log).toEqual(["acquire north:2", "refresh north:3", "refresh north:2"]);
  });
});

export const contracts = () => {
  const Orders = ordersOf([]);
  const Desk = deskOf([]);
  class Plain extends Frond.Node(
    {
      name: "Plain",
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
  class Keyless extends Frond.Node(
    {
      name: "Keyless",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
      params: Frond.Params((): Page => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed("keyless");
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
    const nodes = useNodes({
      orders: [Orders, { shopId: "a" }, { page: 2 }],
      kept: [Orders, { shopId: "a" }, Frond.Params.keep],
      plain: [Plain, { shopId: "a" }],
      keyless: [Keyless, Frond.Key.none, { page: 2 }],
      desk: [Desk],
    });
    const seats: number = nodes.desk.result.seats;
    const plain: number = nodes.plain.result;
    const keyless: string = nodes.keyless.result;
    // @ts-expect-error an entry's value is its node's instance
    const wrong: string = nodes.plain;
    // @ts-expect-error useNodes answers only the entries it was given
    void nodes.missing;
    // @ts-expect-error a keyed node that declares params takes them after its key
    useNodes({ orders: [Orders, { shopId: "a" }] });
    // @ts-expect-error an entry takes the whole params, never a patch of them
    useNodes({ orders: [Orders, { shopId: "a" }, {}] });
    // @ts-expect-error a keyed entry takes its key
    useNodes({ plain: [Plain] });
    // @ts-expect-error a key sets each field to its declared type
    useNodes({ plain: [Plain, { shopId: 1 }] });
    // @ts-expect-error a node without params takes no Frond.Params.keep
    useNodes({ plain: [Plain, { shopId: "a" }, Frond.Params.keep] });
    // @ts-expect-error a keyed node takes its key, never Frond.Key.none
    useNodes({ orders: [Orders, Frond.Key.none, { page: 2 }] });
    // @ts-expect-error a node without a key that declares params takes them after Frond.Key.none
    useNodes({ keyless: [Keyless] });
    // @ts-expect-error a node without params takes no Frond.Key.none
    useNodes({ desk: [Desk, Frond.Key.none] });
    // @ts-expect-error an entry starts with a node class
    useNodes({ desk: ["Desk"] });
    return <p>{`${seats} ${plain} ${keyless} ${wrong}`}</p>;
  };
  return Typed;
};

describe("useNodes over a list", () => {
  test("starts every entry's acquire in one render, and answers the values in the list's order", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const gates = { a: open(), b: open(), c: open() };
    const Orders = ordersOf(log, gates);
    const shops = ["a", "b", "c"];
    const Board = () => {
      const rows = useNodes(
        shops.map((shopId) => [Orders, { shopId }, Frond.Params.keep] as const)
      );
      return <p>{useValues(rows.map((row) => row.result.page)).join(" ")}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("loading");
    expect(log).toEqual(["acquire a:1", "acquire b:1", "acquire c:1"]);

    await settle(() => {
      release(gates.c);
      release(gates.a);
      release(gates.b);
    });
    expect(view.text()).toBe("a:1 b:1 c:1");
  });

  test("a list that grows between renders suspends on the new entries only", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const gate = open();
    const Orders = ordersOf(log, { b: gate });
    let grow: () => void = () => undefined;
    const Board = () => {
      const [shops, setShops] = useState(["a"]);
      grow = () => setShops(["a", "b"]);
      const rows = useNodes(
        shops.map((shopId) => [Orders, { shopId }, Frond.Params.keep] as const)
      );
      return <p>{rows.map((row) => row.key.shopId).join(" ")}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("a");

    await settle(() => grow());
    expect(view.text()).toBe("loading");

    await settle(() => release(gate));
    expect(view.text()).toBe("a b");
    expect(log).toEqual(["acquire a:1", "acquire b:1"]);
  });

  test("entries that answer one at a time render the list once, after the last", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const shops = Array.from({ length: 20 }, (_, index) => `shop${index}`);
    const gates = Object.fromEntries(shops.map((shopId) => [shopId, open()]));
    const Orders = ordersOf(log, gates);
    let renders = 0;
    const Board = () => {
      renders += 1;
      const rows = useNodes(
        shops.map((shopId) => [Orders, { shopId }, Frond.Params.keep] as const)
      );
      return <p>{rows.length}</p>;
    };

    const view = await mount(runtime, <Board />);
    const before = renders;
    for (const shopId of shops.slice(0, -1)) {
      await settle(() => release(gates[shopId] as Deferred.Deferred<void>));
    }
    expect(view.text()).toBe("loading");
    expect(renders).toBe(before);

    await settle(() => release(gates[shops.at(-1) as string] as Deferred.Deferred<void>));
    expect(view.text()).toBe("20");
  });

  test("a map that turns into a list between renders reaches the boundary as a TypeError", async () => {
    const runtime = start();
    const Desk = deskOf([]);
    let toList: () => void = () => undefined;
    const Board = () => {
      const [list, setList] = useState(false);
      toList = () => setList(true);
      const nodes: unknown = useNodes(list ? [[Desk]] : { desk: [Desk] });
      return <p>{nodes === undefined ? "" : "shown"}</p>;
    };

    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("shown");

    await settle(() => toList());
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([expect.any(TypeError)]);
  });

  test("every entry starts before a failed entry reaches the boundary", async () => {
    class Row extends Frond.Node(
      {
        name: "Row",
        key: Frond.Key.structure<{ readonly id: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            if (ctx.key.id === 2) return yield* Effect.fail("offline");
            return ctx.key.id;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const runtime = start();
    expect((await Frond.runEffect(runtime.handle(Row, { id: 2 }).read))._tag).toBe("Failure");
    const Board = () => {
      const rows = useNodes([
        [Row, { id: 1 }],
        [Row, { id: 2 }],
        [Row, { id: 3 }],
      ]);
      return <p>{rows.length}</p>;
    };
    const view = await mount(runtime, <Board />);
    expect(view.text()).toBe("failed");
    expect([1, 2, 3].map((id) => Source.peek(runtime.handle(Row, { id }).state)._tag)).toEqual([
      "Ready",
      "Failed",
      "Ready",
    ]);
  });
});
