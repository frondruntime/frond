import { describe, expect, test } from "bun:test";
import { type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect } from "effect";
import { Frond } from "../../src/index";
import { readyResult } from "../readyResult";
import { host, run, turns } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

class Full extends Error {
  readonly _tag = "Full";
}

/** A seat desk whose acquire ends as `opening` says, with an operation that fails when full. */
const deskOf = (opening: "open" | "closed" | "broken") =>
  class Desk extends Frond.Node(
    {
      // A runtime names one class per name, so each desk the factory makes takes its own.
      name: `Desk.${opening}`,
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ seats: number }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          if (opening === "closed") {
            return yield* Effect.fail("no desk" as const);
          }
          if (opening === "broken") {
            return yield* Effect.die(new Error("desk wiring"));
          }
          return { seats: 4 };
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* (ctx, guests: number) {
            if (guests > ctx.result.seats) {
              return yield* Effect.fail(new Full("full"));
            }
            return guests;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {};

interface Page {
  readonly page: number;
}

/** Orders fetched a page at a time: a refresh to page 2 fails, and one to page 3 dies. */
class Orders extends Frond.Node(
  {
    name: "Orders",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ page: number }>(),
    params: Frond.Params((): Page => ({ page: 1 })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ page: ctx.params.page });
      },
      { timeout: "unbounded" }
    ),
    refresh: Frond.Refresh(
      function* (ctx) {
        if (ctx.params.page === 2) {
          return yield* Effect.fail("unavailable" as const);
        }
        if (ctx.params.page === 3) {
          return yield* Effect.die(new Error("orders wiring"));
        }
      },
      { timeout: "unbounded" }
    ),
  }
) {}

describe("Frond.runEffect", () => {
  test("answers a read's value as a Success", async () => {
    const { runtime, failures } = host();
    const desk = runtime.handle(deskOf("open"));
    expect(await Frond.runEffect(Effect.map(desk.read, (node) => node.result))).toEqual({
      _tag: "Success",
      value: { seats: 4 },
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers an acquire's failure as a typed Failure, which the state holds as Failed", async () => {
    const { realm, runtime, failures } = host();
    const desk = runtime.handle(deskOf("closed"));
    const outcome: Frond.Outcome<
      { readonly result: { readonly seats: number } },
      "no desk" | Frond.NodeConstructionFailed
    > = await Frond.runEffect(desk.read);
    expect(outcome).toEqual({ _tag: "Failure", error: "no desk" });
    const state: Frond.State<{ readonly seats: number }, "no desk" | Frond.NodeConstructionFailed> =
      readyResult(peek(realm, desk.state));
    expect(state).toEqual({ _tag: "Failed", failure: "no desk" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers an acquire's defect as a Defect, never as a Failure, and the state holds it", async () => {
    const { realm, runtime, failures } = host();
    const desk = runtime.handle(deskOf("broken"));
    const outcome = await Frond.runEffect(desk.read);
    expect(outcome._tag).toBe("Defect");
    expect(outcome._tag === "Defect" && outcome.defect).toEqual(new Error("desk wiring"));
    // The handle's own read carries the defect as a value too, apart from the failures.
    const read = await run(Effect.flip(desk.read));
    expect(read._tag).toBe("Defect");
    const state = readyResult(peek(realm, desk.state));
    expect(state._tag).toBe("Defect");
    expect(state._tag === "Defect" && state.defect).toEqual(new Error("desk wiring"));
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers a call's own failure, and a failed node's failure, each as a typed Failure", async () => {
    const { runtime, failures } = host();
    const open = runtime.handle(deskOf("open"));
    const booked: Frond.Outcome<number, Full | "no desk" | Frond.NodeConstructionFailed> =
      await Frond.runEffect(open.operations.book(9));
    expect(booked).toEqual({ _tag: "Failure", error: new Full("full") });
    const closed = runtime.handle(deskOf("closed"));
    const refused: Frond.Outcome<number, Full | "no desk" | Frond.NodeConstructionFailed> =
      await Frond.runEffect(closed.operations.book(2));
    expect(refused).toEqual({ _tag: "Failure", error: "no desk" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers a refresh's failure as a Failure and its defect as a Defect, each held by refreshState", async () => {
    const { realm, runtime, failures } = host();
    const orders = runtime.handle(Orders);
    await run(orders.read);
    const failed: Frond.Outcome<void, "unavailable" | Frond.NodeConstructionFailed> =
      await Frond.runEffect(orders.refresh({ page: 2 }));
    expect(failed).toEqual({ _tag: "Failure", error: "unavailable" });
    const failedState: Frond.RefreshState<"unavailable"> = peek(realm, orders.refreshState);
    expect(failedState).toEqual({ _tag: "Failed", failure: "unavailable" });
    const died = await Frond.runEffect(orders.refresh({ page: 3 }));
    expect(died._tag === "Defect" && died.defect).toEqual(new Error("orders wiring"));
    const diedState = peek(realm, orders.refreshState);
    expect(diedState._tag === "Defect" && diedState.defect).toEqual(new Error("orders wiring"));
    // A refresh that fails or dies leaves the node's value and params as they were.
    expect(readyResult(peek(realm, orders.state))).toEqual({ _tag: "Ready", value: { page: 1 } });
    expect(peek(realm, orders.params)).toEqual({ page: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers a read after the runtime's stop as Interrupted with Stopped", async () => {
    const { runtime, failures } = host();
    const desk = runtime.handle(deskOf("open"));
    await run(runtime.stop);
    expect(await Frond.runEffect(desk.read)).toEqual({ _tag: "Interrupted", reason: "Stopped" });
    expect(failures).toEqual([]);
  });

  test("answers Interrupted with Aborted when its signal aborts a read in flight, and the acquire runs on", async () => {
    const { realm, runtime, failures } = host();
    const gate = Deferred.makeUnsafe<void>();
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(gate);
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const slow = runtime.handle(Slow);
    const controller = new AbortController();
    const reading = Frond.runEffect(slow.read, { signal: controller.signal });
    await run(turns);
    expect(readyResult(peek(realm, slow.state))).toEqual({ _tag: "Pending" });
    controller.abort();
    expect(await reading).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    await run(turns);
    expect(readyResult(peek(realm, slow.state))).toEqual({ _tag: "Pending" });
    await run(Deferred.succeed(gate, undefined));
    await run(turns);
    expect(readyResult(peek(realm, slow.state))).toEqual({ _tag: "Ready", value: 1 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers a signal aborted before the run as Interrupted with Aborted", async () => {
    const { runtime, failures } = host();
    const desk = runtime.handle(deskOf("open"));
    const controller = new AbortController();
    controller.abort();
    expect(await Frond.runEffect(desk.read, { signal: controller.signal })).toEqual({
      _tag: "Interrupted",
      reason: "Aborted",
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("never rejects: a defect of the Effect itself answers a Defect, and a failure beside a defect answers the Failure", async () => {
    const defect = new Error("outside the runtime");
    expect(await Frond.runEffect(Effect.die(defect))).toEqual({ _tag: "Defect", defect });
    const mixed: Effect.Effect<
      never,
      Frond.ReadError<"no desk" | Frond.NodeConstructionFailed>
    > = Effect.failCause(
      Cause.combine(Cause.die(defect), Cause.fail({ _tag: "Failed", failure: "no desk" } as const))
    );
    expect(await Frond.runEffect(mixed)).toEqual({ _tag: "Failure", error: "no desk" });
  });

  test("types each answer by the failures its path can reach", async () => {
    const { runtime } = host();
    const closed = runtime.handle(deskOf("closed"));
    const read: Effect.Effect<
      { readonly result: { readonly seats: number } },
      Frond.ReadError<"no desk" | Frond.NodeConstructionFailed>
    > = closed.read;
    const call: Effect.Effect<
      number,
      Frond.ReadError<Full | "no desk" | Frond.NodeConstructionFailed>
    > = closed.operations.book(1);
    // @ts-expect-error a call can answer the node's own failure, not only the operation's
    // @effect-diagnostics-next-line missingEffectError:off
    const narrowCall: Effect.Effect<number, Frond.ReadError<Full>> = closed.operations.book(1);
    const orders = runtime.handle(Orders);
    const refresh: Effect.Effect<
      void,
      Frond.ReadError<"unavailable" | Frond.NodeConstructionFailed>
    > = orders.refresh();
    const refreshState: Computed<Frond.RefreshState<"unavailable">> = orders.refreshState;
    // @ts-expect-error a read can answer the node's failure, so it is not typed as never failing
    // @effect-diagnostics-next-line missingEffectError:off
    const narrowRead: Effect.Effect<
      { readonly seats: number },
      Frond.ReadError<never>
    > = closed.read;
    expect([read, call, narrowCall, refresh, refreshState, narrowRead].length).toBe(6);
    await run(runtime.stop);
  });
});
