import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Box, type Computed, Realm } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect, Exit } from "effect";
import { Activity, act, StrictMode, Suspense, useState } from "react";
import { useNode } from "../src/index";
import { flush, guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

describe("useNode", () => {
  test("suspends while the node acquires, then renders its value, on one acquire", async () => {
    const runtime = start();
    const gate = Deferred.makeUnsafe<void>();
    let acquires = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ seats: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            yield* Deferred.await(gate);
            return { seats: 4 };
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result.seats}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("loading");
    expect(acquires).toBe(1);

    Deferred.doneUnsafe(gate, Exit.void);
    await flush();
    expect(view.text()).toBe("4");
    expect(acquires).toBe(1);
  });

  test("two components and StrictMode's double render share one acquire", async () => {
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
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(
      runtime,
      <StrictMode>
        <Seats />
        <Seats />
      </StrictMode>
    );
    expect(view.text()).toBe("11");
    expect(acquires).toBe(1);
  });

  test("an unmount evicts nothing: a remount renders the same incarnation, on one acquire", async () => {
    const realm = Realm.make();
    const runtime = start(realm);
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
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;
    let setShown: (shown: boolean) => void = () => undefined;
    const Shell = () => {
      const [shown, set] = useState(true);
      setShown = set;
      return shown ? <Seats /> : <p>hidden</p>;
    };

    const view = await mount(runtime, <Shell />);
    expect(view.text()).toBe("1");
    await act(async () => setShown(false));
    expect(view.text()).toBe("hidden");
    expect(peek(realm, runtime.handle(Desk).state)._tag).toBe("Ready");

    await act(async () => setShown(true));
    expect(view.text()).toBe("1");
    expect(acquires).toBe(1);
  });

  test("an evict while mounted suspends again and renders the next incarnation's value", async () => {
    const runtime = start();
    const second = Deferred.makeUnsafe<void>();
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
            if (acquires > 1) {
              yield* Deferred.await(second);
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("1");

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await flush();
    expect(view.text()).toBe("loading");
    expect(acquires).toBe(2);

    Deferred.doneUnsafe(second, Exit.void);
    await flush();
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("an evict while mounted whose next acquire answers at once renders it, logging nothing", async () => {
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
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("1");

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await flush();
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("what a failed or died node throws to the boundary finds its failure report", async () => {
    const runtime = start();
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("broken" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Crashed extends Frond.Node(
      {
        name: "Crashed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(new Error("crashed"));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Shown = () => <p>{useNode(Broken).result}</p>;
    const Died = () => <p>{String(useNode(Crashed).result)}</p>;

    const failed = await mount(runtime, <Shown />);
    const died = await mount(runtime, <Died />);
    expect(failed.text()).toBe("failed");
    expect(died.text()).toBe("failed");
    const [broken] = failed.caught;
    const [crashed] = died.caught;
    expect(Frond.Report.from(broken)?.node?.name).toBe("Broken");
    expect(Frond.Report.from(crashed)?.code).toBe("frond/defect");
  });

  test("a Failed node reaches the boundary, and after an evict a reset acquires again", async () => {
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
            if (acquires === 1) {
              return yield* Effect.fail("broken" as const);
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Failure", error: "broken" }]);

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await view.render(1);
    await flush();
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("a node whose acquire died reaches the boundary as a Defect, not as a Failure", async () => {
    const runtime = start();
    const defect = new Error("desk wiring");
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(defect);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Defect", defect }]);
  });

  test("a stop while suspended reaches the boundary once, without reading again", async () => {
    const runtime = start();
    let acquires = 0;
    let renders = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.never;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => {
      renders += 1;
      return <p>{useNode(Desk).result}</p>;
    };

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("loading");

    await act(() => Effect.runPromise(runtime.stop));
    await flush();
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Interrupted", reason: "Stopped" }]);
    expect(acquires).toBe(1);

    const settled = renders;
    await flush();
    expect(renders).toBe(settled);
  });

  test("a node first read after stop reaches the boundary without an acquire", async () => {
    const runtime = start();
    await Effect.runPromise(runtime.stop);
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
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Interrupted", reason: "Stopped" }]);
    expect(acquires).toBe(0);
  });
  test("an acquire that interrupts itself reaches the boundary once, and a later evict suspends again", async () => {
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
            if (acquires === 1) {
              return yield* Effect.interrupt;
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{useNode(Desk).result}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Interrupted", reason: "AcquireInterrupted" }]);

    await act(() => Effect.runPromise(runtime.handle(Desk).read));
    await view.render(1);
    await flush();
    expect(view.text()).toBe("2");

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await flush();
    expect(view.text()).toBe("3");
    expect(view.caught).toHaveLength(1);
    expect(acquires).toBe(3);
  });
  test("a key written inline in StrictMode's double render names one instance, on one acquire", async () => {
    const runtime = start();
    const acquired: Array<string> = [];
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
            return yield* Effect.succeed(`orders of ${ctx.key.shopId}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const List = () => <p>{useNode(Orders, { shopId: "a" }).result}</p>;

    const view = await mount(
      runtime,
      <StrictMode>
        <List />
        <List />
      </StrictMode>
    );
    expect(view.text()).toBe("orders of aorders of a");
    expect(acquired).toEqual(["a"]);
  });

  test("a key that changes between renders suspends on the instance it now names", async () => {
    const runtime = start();
    const gate = Deferred.makeUnsafe<void>();
    const acquired: Array<string> = [];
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
            if (ctx.key.shopId === "b") {
              yield* Deferred.await(gate);
            }
            return `orders of ${ctx.key.shopId}`;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const List = ({ shopId }: { readonly shopId: string }) => (
      <p>{useNode(Orders, { shopId }).result}</p>
    );
    let pick: (shopId: string) => void = () => undefined;
    const Picker = () => {
      const [shopId, setShopId] = useState("a");
      pick = setShopId;
      return <List shopId={shopId} />;
    };

    const view = await mount(runtime, <Picker />);
    expect(view.text()).toBe("orders of a");

    await act(() => pick("b"));
    await flush();
    expect(view.text()).toBe("loading");
    expect(acquired).toEqual(["a", "b"]);

    Deferred.doneUnsafe(gate, Exit.void);
    await flush();
    expect(view.text()).toBe("orders of b");

    await act(() => pick("a"));
    await flush();
    expect(view.text()).toBe("orders of a");
    expect(acquired).toEqual(["a", "b"]);
  });
});

interface Page {
  readonly page: number;
  readonly filter: string;
}

const label = (params: Page): string => `${params.filter}:${params.page}`;

const peek = <V,>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/**
 * Orders at a shop, fetched for a page and a filter. Each acquire and each refresh body logs the
 * params it runs with, then waits on the next gate in `gates`, if any. A refresh for the filter
 * `broken` fails.
 */
const ordersOf = (log: Array<string>, gates: Array<Deferred.Deferred<void>> = []) => {
  const hold = Effect.suspend(() => {
    const gate = gates.shift();
    return gate === undefined ? Effect.void : Deferred.await(gate);
  });
  return class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<{ items: Box<string> }>(),
      params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          log.push(`acquire ${label(ctx.params)}`);
          yield* hold;
          return { items: Box.make(ctx.realm, label(ctx.params)) };
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* (ctx) {
          log.push(`refresh ${label(ctx.params)}`);
          yield* hold;
          if (ctx.params.filter === "broken") {
            return yield* Effect.fail("broken" as const);
          }
          ctx.update((_read, write) => {
            write(ctx.result.items, label(ctx.params));
          });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};
};

type Orders = ReturnType<typeof ordersOf>;

/** The orders of shop `a` for params the test sets through `set`. */
const pickerOf = (Orders: Orders, first: Page) => {
  let set: (params: Page) => void = () => undefined;
  let show: (shown: boolean) => void = () => undefined;
  const List = ({ params }: { readonly params: Page }) => (
    <p>{useValue(useNode(Orders, { shopId: "a" }, params).result.items)}</p>
  );
  const Picker = () => {
    const [params, setParams] = useState(first);
    const [shown, setShown] = useState(true);
    set = setParams;
    show = setShown;
    return shown ? <List params={params} /> : null;
  };
  return {
    Picker,
    set: (params: Page) => settle(() => set(params)),
    hide: () => settle(() => show(false)),
  };
};

describe("useNode with params", () => {
  test("on an Idle node acquires once with the params, and a sibling reads them", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const List = () => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, { page: 2, filter: "all" }).result.items)}</p>
    );
    const Params = () => <p>|{useValue(runtime.handle(Orders, { shopId: "a" }).params).page}</p>;

    const view = await mount(
      runtime,
      <StrictMode>
        <List />
        <Params />
      </StrictMode>
    );
    expect(view.text()).toBe("all:2|2");
    expect(log).toEqual(["acquire all:2"]);
  });

  test("the params that acquired an Idle node from a component gone before it committed refresh once another refresh moved them", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const acquired = open();
    const Orders = ordersOf(log, [acquired]);
    const List = () => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, { page: 1, filter: "all" }).result.items)}</p>
    );
    let show: (shown: boolean) => void = () => undefined;
    const Toggle = () => {
      const [shown, setShown] = useState(true);
      show = setShown;
      return shown ? (
        <Suspense fallback={<p>waiting</p>}>
          <List />
        </Suspense>
      ) : null;
    };

    const first = await mount(runtime, <Toggle />);
    expect(first.text()).toBe("waiting");
    await settle(() => show(false));
    await settle(() => release(acquired));
    expect(first.text()).toBe("");
    await Effect.runPromise(
      runtime.handle(Orders, { shopId: "a" }).refresh({ page: 1, filter: "open" })
    );

    const view = await mount(runtime, <List />);
    await flush();
    expect(view.text()).toBe("all:1");
    expect(log).toEqual(["acquire all:1", "refresh open:1", "refresh all:1"]);
  });

  test("params that change after mount refresh once, without suspending", async () => {
    const realm = Realm.make();
    const runtime = start(realm);
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const Orders = ordersOf(log, gates);
    const picker = pickerOf(Orders, { page: 1, filter: "all" });

    const view = await mount(runtime, <picker.Picker />);
    expect(view.text()).toBe("all:1");

    const gate = open();
    gates.push(gate);
    await picker.set({ page: 2, filter: "all" });
    await flush();
    expect(view.text()).toBe("all:1");
    expect(peek(realm, runtime.handle(Orders, { shopId: "a" }).refreshState)._tag).toBe("Running");

    await settle(() => release(gate));
    expect(view.text()).toBe("all:2");
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
  });

  test("params equal by value to the node's refresh nothing, on mount or on a render", async () => {
    const runtime = start();
    const log: Array<string> = [];
    class Report extends Frond.Node(
      {
        name: "Report",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ range: { from: 0, to: 10 } })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            log.push("acquire");
            return yield* Effect.succeed("report");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            log.push("refresh");
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let rerender: () => void = () => undefined;
    const Shown = () => {
      const [, setCount] = useState(0);
      rerender = () => setCount((count) => count + 1);
      return <p>{useNode(Report, { shopId: "a" }, { range: { to: 10, from: 0 } }).result}</p>;
    };

    const view = await mount(
      runtime,
      <StrictMode>
        <Shown />
      </StrictMode>
    );
    expect(view.text()).toBe("report");

    await act(() => rerender());
    await flush();
    expect(view.text()).toBe("report");
    expect(log).toEqual(["acquire"]);
  });

  test("two components with different params on an Idle node: the later lands, and neither suspends for it", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const acquired = open();
    release(acquired);
    const refreshed = open();
    const Orders = ordersOf(log, [acquired, refreshed]);
    const List = ({ page }: { readonly page: number }) => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, { page, filter: "all" }).result.items)}</p>
    );

    const view = await mount(
      runtime,
      <>
        <List page={1} />
        <List page={2} />
      </>
    );
    expect(view.text()).toBe("all:1all:1");
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);

    await settle(() => release(refreshed));
    expect(view.text()).toBe("all:2all:2");
    expect(log).toEqual(["acquire all:1", "refresh all:2"]);
  });

  test("two components with params written inline on a Ready node each ask once, and the later lands", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const Orders = ordersOf(log, gates);
    await act(() => Effect.runPromise(runtime.handle(Orders, { shopId: "a" }).read));
    const refreshed = open();
    gates.push(refreshed);
    const List = ({ page }: { readonly page: number }) => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, { page, filter: "all" }).result.items)}</p>
    );

    const view = await mount(
      runtime,
      <>
        <List page={2} />
        <List page={3} />
      </>
    );
    expect(view.text()).toBe("all:1all:1");
    await settle(() => release(refreshed));
    expect(view.text()).toBe("all:3all:3");
    expect(log).toEqual(["acquire all:1", "refresh all:3"]);
  });

  test("a refresh that fails keeps the value, throws nothing, and its failure is the refresh state", async () => {
    const realm = Realm.make();
    const runtime = start(realm);
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const picker = pickerOf(Orders, { page: 1, filter: "all" });

    const view = await mount(runtime, <picker.Picker />);
    await picker.set({ page: 1, filter: "broken" });
    await flush();
    expect(view.text()).toBe("all:1");
    expect(view.caught).toEqual([]);
    const handle = runtime.handle(Orders, { shopId: "a" });
    expect(peek(realm, handle.refreshState)).toEqual({ _tag: "Failed", failure: "broken" });
    expect(peek(realm, handle.params)).toEqual({ page: 1, filter: "all" });
  });

  test("params that are not plain data reach the boundary as their TypeError", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const picker = pickerOf(Orders, { page: 1, filter: "all" });

    const view = await mount(runtime, <picker.Picker />);
    await picker.set({ page: new Date(0) as unknown as number, filter: "all" });
    await flush();
    expect(view.text()).toBe("failed");
    expect(view.caught).toHaveLength(1);
    expect(view.caught[0]).toBeInstanceOf(TypeError);
    expect(log).toEqual(["acquire all:1"]);
  });

  test("an unmount with a refresh in flight logs nothing, and the refresh still lands", async () => {
    const realm = Realm.make();
    const runtime = start(realm);
    const log: Array<string> = [];
    const gates: Array<Deferred.Deferred<void>> = [];
    const Orders = ordersOf(log, gates);
    const picker = pickerOf(Orders, { page: 1, filter: "all" });

    const view = await mount(runtime, <picker.Picker />);
    const gate = open();
    gates.push(gate);
    await picker.set({ page: 3, filter: "all" });
    await flush();
    await picker.hide();
    expect(view.text()).toBe("");

    await settle(() => release(gate));
    expect(peek(realm, runtime.handle(Orders, { shopId: "a" }).params)).toEqual({
      page: 3,
      filter: "all",
    });
    expect(log).toEqual(["acquire all:1", "refresh all:3"]);
  });

  test("Frond.Params.keep acquires an Idle node with its declared params and refreshes nothing", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const Kept = () => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, Frond.Params.keep).result.items)}</p>
    );

    const view = await mount(
      runtime,
      <StrictMode>
        <Kept />
      </StrictMode>
    );
    expect(view.text()).toBe("all:1");

    await act(() =>
      Effect.runPromise(runtime.handle(Orders, { shopId: "a" }).refresh({ page: 3, filter: "all" }))
    );
    await flush();
    expect(view.text()).toBe("all:3");
    expect(log).toEqual(["acquire all:1", "refresh all:3"]);
  });

  test("params written inline ask again once shown from a hidden Activity, after another refresh moved the node's", async () => {
    const runtime = start();
    const log: Array<string> = [];
    const Orders = ordersOf(log);
    const List = () => (
      <p>{useValue(useNode(Orders, { shopId: "a" }, { page: 2, filter: "all" }).result.items)}</p>
    );
    let show: (mode: "visible" | "hidden") => void = () => undefined;
    const Toggle = () => {
      const [mode, setMode] = useState<"visible" | "hidden">("visible");
      show = setMode;
      return (
        <Activity mode={mode}>
          <List />
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("all:2");
    await settle(() => show("hidden"));
    await act(() =>
      Effect.runPromise(runtime.handle(Orders, { shopId: "a" }).refresh({ page: 3, filter: "all" }))
    );
    await settle(() => show("visible"));
    expect(view.text()).toBe("all:2");
    expect(log).toEqual(["acquire all:2", "refresh all:3", "refresh all:2"]);
  });

  test("a node without a key takes its params after Frond.Key.none, and refreshes when they change", async () => {
    const runtime = start();
    const log: Array<string> = [];
    class Theme extends Frond.Node(
      {
        name: "Theme",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ mode: Box<string> }>(),
        params: Frond.Params(() => ({ mode: "light" })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            log.push(`acquire ${ctx.params.mode}`);
            return yield* Effect.succeed({ mode: Box.make(ctx.realm, ctx.params.mode) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            log.push(`refresh ${ctx.params.mode}`);
            yield* Effect.void;
            ctx.update((_read, write) => {
              write(ctx.result.mode, ctx.params.mode);
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let set: (mode: string) => void = () => undefined;
    const Shown = () => {
      const [mode, setMode] = useState("dark");
      set = setMode;
      return <p>{useValue(useNode(Theme, Frond.Key.none, { mode }).result.mode)}</p>;
    };

    const view = await mount(
      runtime,
      <StrictMode>
        <Shown />
      </StrictMode>
    );
    expect(view.text()).toBe("dark");

    await settle(() => set("contrast"));
    expect(view.text()).toBe("contrast");
    expect(log).toEqual(["acquire dark", "refresh contrast"]);
  });
});

export const contracts = () => {
  const Orders = ordersOf([]);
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
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  class Keyless extends Frond.Node(
    {
      name: "Keyless",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      params: Frond.Params((): Page => ({ page: 1, filter: "all" })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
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
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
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
  const Typed = () => {
    // @ts-expect-error a keyed node that declares params takes them after its key
    useNode(Orders, { shopId: "a" });
    useNode(Orders, { shopId: "a" }, { page: 2, filter: "all" });
    // @ts-expect-error useNode takes the whole params, never a patch of them
    useNode(Orders, { shopId: "a" }, { page: 2 });
    // @ts-expect-error params set each field to its declared type
    useNode(Orders, { shopId: "a" }, { page: "2", filter: "all" });
    // @ts-expect-error a node without params takes none
    useNode(Plain, { shopId: "a" }, { page: 2 });
    useNode(Orders, { shopId: "a" }, Frond.Params.keep);
    // @ts-expect-error a node without params takes no Frond.Params.keep
    useNode(Plain, { shopId: "a" }, Frond.Params.keep);
    // @ts-expect-error a keyed node takes its key, never Frond.Key.none
    useNode(Orders, Frond.Key.none, { page: 2, filter: "all" });
    // @ts-expect-error a node without a key takes Frond.Key.none before its params
    useNode(Keyless, { page: 2, filter: "all" });
    // @ts-expect-error a node without a key that declares params takes them after Frond.Key.none
    useNode(Keyless);
    // @ts-expect-error a node without a key that declares params takes them after Frond.Key.none
    useNode(Keyless, Frond.Key.none);
    useNode(Keyless, Frond.Key.none, { page: 2, filter: "all" });
    useNode(Keyless, Frond.Key.none, Frond.Params.keep);
    // @ts-expect-error a node without params takes no Frond.Key.none
    useNode(Desk, Frond.Key.none);
    useNode(Desk);
    return null;
  };
  return Typed;
};

describe("useNode on a node whose value may go stale", () => {
  const counterOf = (
    resultValidity: Exclude<Frond.ResultValidity, { policy: "static" }> = { policy: "manual" }
  ) => {
    const log = { refreshes: 0 };
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number> }>(),
        resultValidity,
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
            log.refreshes += 1;
            ctx.update((_read, write) => {
              write(ctx.result.count, log.refreshes);
            });
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Count = () => <p>{useValue(useNode(Counter).result.count)}</p>;
    return { Counter, Count, log };
  };

  test("a invalidate while mounted refreshes at once and renders the new value", async () => {
    const runtime = start();
    const { Counter, Count, log } = counterOf();
    const view = await mount(runtime, <Count />);
    expect(view.text()).toBe("0");

    await act(() => Effect.runPromise(runtime.handle(Counter).validity.invalidate));
    await flush();
    expect(log.refreshes).toBe(1);
    expect(view.text()).toBe("1");
  });

  test("a value marked stale while unmounted refreshes once the next useNode mounts", async () => {
    const runtime = start();
    const { Counter, Count, log } = counterOf();
    let show: (shown: boolean) => void = () => undefined;
    const Toggle = () => {
      const [shown, setShown] = useState(true);
      show = setShown;
      return shown ? <Count /> : <p>hidden</p>;
    };
    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("0");
    await act(async () => {
      show(false);
    });
    await flush();
    await Effect.runPromise(runtime.handle(Counter).validity.invalidate);
    await flush();
    expect(log.refreshes).toBe(0);

    await act(async () => {
      show(true);
    });
    await flush();
    expect(log.refreshes).toBe(1);
    expect(view.text()).toBe("1");
  });

  test("a component mounting beside one already watching reads, and starts the refresh owed", async () => {
    const runtime = start();
    const { Count, log } = counterOf({ policy: "timeBound", staleAfter: "20 millis" });
    let show: (shown: boolean) => void = () => undefined;
    const Second = () => {
      const [shown, setShown] = useState(false);
      show = setShown;
      return shown ? <Count /> : null;
    };
    const view = await mount(
      runtime,
      <>
        <Count />
        <Second />
      </>
    );
    expect(view.text()).toBe("0");
    await act(() => Effect.runPromise(Effect.sleep("40 millis")));

    await act(async () => {
      show(true);
    });
    await flush();
    expect(log.refreshes).toBe(1);
    expect(view.text()).toBe("11");
  });

  test("selecting a key shown before reads it again, and starts the refresh it owes", async () => {
    const runtime = start();
    const log: Record<string, number> = { a: 0, b: 0 };
    class Price extends Frond.Node(
      {
        name: "Price",
        key: Frond.Key.structure<string>(),
        result: Frond.Result.type<{ count: Box<number> }>(),
        resultValidity: { policy: "timeBound", staleAfter: "20 millis" },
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
            log[ctx.key] = (log[ctx.key] ?? 0) + 1;
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Shown = ({ id }: { readonly id: string }) => (
      <p>{useValue(useNode(Price, id).result.count)}</p>
    );
    let pick: (id: string) => void = () => undefined;
    const Picker = () => {
      const [id, setId] = useState("a");
      pick = setId;
      return <Shown id={id} />;
    };
    // A sibling keeps watching `a`, so no first watcher's read fires when the picker comes back.
    await mount(
      runtime,
      <>
        <Shown id="a" />
        <Picker />
      </>
    );
    await act(async () => {
      pick("b");
    });
    await flush();
    await act(() => Effect.runPromise(Effect.sleep("40 millis")));

    await act(async () => {
      pick("a");
    });
    await flush();
    expect(log["a"]).toBe(1);
  });
});
