import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Deferred, Effect } from "effect";
import { Activity, act, StrictMode, useState } from "react";
import { useNodeRead } from "../src/index";
import { flush, guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

/** The states a component rendered, each run of equal ones counted once. */
const changes = (seen: ReadonlyArray<string>): ReadonlyArray<string> =>
  seen.filter((tag, index) => index === 0 || seen[index - 1] !== tag);

/** What a component shows for a state: the value once `Ready`, otherwise the tag. */
const label = (state: Frond.State<unknown, unknown>): string => {
  switch (state._tag) {
    case "Ready":
      return String((state.value as { readonly result: unknown }).result);
    case "Failed":
      return `Failed ${String(state.failure)}`;
    default:
      return state._tag;
  }
};

describe("useNodeRead", () => {
  test("answers Idle, then Pending, then Ready, on one acquire, without suspending", async () => {
    const runtime = start();
    const gate = open();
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
            yield* Deferred.await(gate);
            return 4;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const seen: Array<string> = [];
    const Seats = () => {
      const state = useNodeRead(Desk);
      seen.push(state._tag);
      return <p>{label(state)}</p>;
    };

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("Pending");

    await settle(() => release(gate));
    expect(view.text()).toBe("4");
    expect(changes(seen)).toEqual(["Idle", "Pending", "Ready"]);
    expect(acquires).toBe(1);
  });

  test("StrictMode's double effects and two components share one acquire", async () => {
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
    const Seats = () => <p>{label(useNodeRead(Desk))}</p>;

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

  test("a Failed and a Defect node are answered as their states, and no boundary catches them", async () => {
    const runtime = start();
    const defect = new Error("desk wiring");
    class Closed extends Frond.Node(
      {
        name: "Closed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("no desk" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Broken extends Frond.Node(
      {
        name: "Broken",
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
    let broken: Frond.State<unknown, Frond.NodeConstructionFailed> | undefined;
    const Desks = () => {
      const state = useNodeRead(Broken);
      broken = state;
      return (
        <p>
          {label(useNodeRead(Closed))}|{label(state)}
        </p>
      );
    };

    const view = await mount(runtime, <Desks />);
    expect(view.text()).toBe("Failed no desk|Defect");
    expect(broken).toEqual({ _tag: "Defect", defect });
    expect(view.caught).toEqual([]);
  });

  test("a stop while the node acquires reaches the boundary as Stopped, once", async () => {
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
      return <p>{label(useNodeRead(Desk))}</p>;
    };

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("Pending");

    await act(() => Effect.runPromise(runtime.stop));
    await flush();
    expect(view.text()).toBe("failed");
    expect(view.caught).toEqual([{ _tag: "Interrupted", reason: "Stopped" }]);
    expect(acquires).toBe(1);

    const settled = renders;
    await flush();
    expect(renders).toBe(settled);
  });

  test("an acquire that interrupts itself leaves the node Idle and reads nothing more until it leaves Idle", async () => {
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
    const Seats = () => <p>{label(useNodeRead(Desk))}</p>;

    const view = await mount(runtime, <Seats />);
    await flush();
    expect(view.text()).toBe("Idle");
    expect(view.caught).toEqual([]);
    expect(acquires).toBe(1);

    await act(() => Effect.runPromise(runtime.handle(Desk).read));
    await flush();
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("params written inline on a node an interrupted acquire left Idle read nothing more and render no more", async () => {
    const runtime = start();
    let acquires = 0;
    let renders = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
        params: Frond.Params(() => ({ floor: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.interrupt;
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
    const Seats = () => {
      renders += 1;
      return <p>{label(useNodeRead(Desk, Frond.Key.none, { floor: 2 }))}</p>;
    };

    const view = await mount(runtime, <Seats />);
    await flush();
    expect(view.text()).toBe("Idle");
    expect(acquires).toBe(1);
    const settled = renders;
    await flush();
    expect(renders).toBe(settled);
    expect(acquires).toBe(1);
  });

  test("an evict while mounted acquires again, and the component never suspends", async () => {
    const runtime = start();
    const second = open();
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
    const Seats = () => <p>{label(useNodeRead(Desk))}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("1");

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await flush();
    expect(view.text()).toBe("Pending");
    expect(acquires).toBe(2);

    await settle(() => release(second));
    expect(view.text()).toBe("2");
    expect(acquires).toBe(2);
  });

  test("an evict while the node acquires reads again once the read answers Evicted", async () => {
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
              return yield* Effect.never;
            }
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Seats = () => <p>{label(useNodeRead(Desk))}</p>;

    const view = await mount(runtime, <Seats />);
    expect(view.text()).toBe("Pending");

    await act(() => Effect.runPromise(runtime.handle(Desk).evict));
    await flush();
    expect(view.text()).toBe("2");
    expect(view.caught).toEqual([]);
    expect(acquires).toBe(2);
  });

  test("in a hidden Activity starts no acquire, and acquires once shown", async () => {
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
    let reveal: () => void = () => undefined;
    const Seats = () => <p>{label(useNodeRead(Desk))}</p>;
    const Toggle = () => {
      const [mode, setMode] = useState<"hidden" | "visible">("hidden");
      reveal = () => setMode("visible");
      return (
        <Activity mode={mode}>
          <Seats />
        </Activity>
      );
    };

    const view = await mount(runtime, <Toggle />);
    expect(view.text()).toBe("");
    expect(acquires).toBe(0);

    await settle(() => reveal());
    expect(view.text()).toBe("4");
    expect(acquires).toBe(1);
  });

  test("with params on an Idle node acquires once with them", async () => {
    const runtime = start();
    const acquired: Array<number> = [];
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired.push(ctx.params.page);
            return yield* Effect.succeed(`page ${ctx.params.page}`);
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
    const List = () => <p>{label(useNodeRead(Orders, { shopId: "a" }, { page: 2 }))}</p>;

    const view = await mount(
      runtime,
      <StrictMode>
        <List />
      </StrictMode>
    );
    expect(view.text()).toBe("page 2");
    expect(acquired).toEqual([2]);
  });

  test("params that are not plain data reach the boundary as their TypeError", async () => {
    const runtime = start();
    const acquired: Array<number> = [];
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired.push(ctx.params.page);
            return yield* Effect.succeed(`page ${ctx.params.page}`);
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
    const page = new Date(0) as unknown as number;
    const List = () => <p>{label(useNodeRead(Orders, { shopId: "a" }, { page }))}</p>;

    const view = await mount(runtime, <List />);
    expect(view.text()).toBe("failed");
    expect(view.caught).toHaveLength(1);
    expect(view.caught[0]).toBeInstanceOf(TypeError);
    expect(acquired).toEqual([]);
  });

  test("params that keep their identity, mounted while another read acquires, refresh once the node is Ready", async () => {
    const runtime = start();
    const fetched: Array<string> = [];
    const acquiring = open();
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            fetched.push(`acquire ${ctx.params.page}`);
            yield* Deferred.await(acquiring);
            return "orders";
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            fetched.push(`refresh ${ctx.params.page}`);
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const second = { page: 2 };
    const List = () => <p>{label(useNodeRead(Orders, { shopId: "a" }, second))}</p>;
    Effect.runFork(runtime.handle(Orders, { shopId: "a" }).read);
    await flush();

    const view = await mount(runtime, <List />);
    expect(view.text()).toBe("Pending");
    await settle(() => release(acquiring));
    expect(view.text()).toBe("orders");
    expect(fetched).toEqual(["acquire 1", "refresh 2"]);
  });
});

export const contracts = () => {
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<never>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.fail("closed" as const);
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
          return yield* Effect.succeed(4);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const Typed = () => {
    const desk: Frond.State<{ readonly result: number }, Frond.NodeConstructionFailed> =
      useNodeRead(Desk);
    const orders: Frond.State<{ readonly result: never }, "closed" | Frond.NodeConstructionFailed> =
      useNodeRead(Orders, { shopId: "a" }, { page: 2 });
    // @ts-expect-error the state is answered, never the value
    const value: number = useNodeRead(Desk);
    // @ts-expect-error a keyed node that declares params takes them after its key
    useNodeRead(Orders, { shopId: "a" });
    // @ts-expect-error a node without a key takes none
    useNodeRead(Desk, { shopId: "a" });
    const kept: Frond.State<{ readonly result: never }, "closed" | Frond.NodeConstructionFailed> =
      useNodeRead(Orders, { shopId: "a" }, Frond.Params.keep);
    // @ts-expect-error a node without params takes no Frond.Params.keep
    useNodeRead(Desk, Frond.Key.none, Frond.Params.keep);
    return [desk, orders, kept, value];
  };
  return Typed;
};
