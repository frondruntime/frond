import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { useValue } from "@frondruntime/sorus-react";
import { Deferred, Effect } from "effect";
import { useHandle } from "../src/index";
import { flush, guardEachTest, mount, open, release, settle, start } from "./reactTestFixtures";

guardEachTest();

describe("busy and landedAt", () => {
  test("a component reading both renders again when a refresh starts and when it lands", async () => {
    const runtime = start();
    const gates = [open(), open()];
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.params.page);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            const gate = gates.shift();
            if (gate !== undefined) {
              yield* Deferred.await(gate);
            }
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const Status = () => {
      const ledger = useHandle(Ledger);
      const busy = useValue(ledger.busy);
      const landedAt = useValue(ledger.landedAt);
      return <p>{`${busy ? "busy" : "idle"} ${landedAt ?? "none"}`}</p>;
    };
    const view = await mount(runtime, <Status />);
    expect(view.text()).toBe("idle none");

    const ledger = runtime.handle(Ledger);
    await settle(() => Effect.runFork(ledger.read));
    const [state, acquired] = view.text().split(" ");
    expect(state).toBe("idle");
    expect(Number(acquired)).toBeGreaterThan(0);

    const [gate] = gates;
    await settle(() => Effect.runFork(ledger.refresh({ page: 2 })));
    expect(view.text()).toBe(`busy ${acquired}`);
    if (gate !== undefined) {
      await settle(() => release(gate));
    }
    await flush();
    const [after, refreshed] = view.text().split(" ");
    expect(after).toBe("idle");
    expect(Number(refreshed)).toBeGreaterThan(Number(acquired));
  });
});
