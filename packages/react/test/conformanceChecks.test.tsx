// Each check of the conformance kit, seen to fail: a deliberately broken scenario per check, run
// on the T0 host, fails that check and no other. A check never seen to fail would report green
// for a renderer that breaks it.
import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Box, Realm, Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useNode } from "../src/index";
import { domHost } from "./conformance/domHost";
import { runScenario, type Scenario, sourceValue, useProbe } from "./conformance/kit";

const host = domHost({ name: "T0 react-dom on happy-dom", dom: "happy-dom", drive: "act" });

class Counter extends Frond.Node(
  {
    name: "Counter",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ count: Box.make(ctx.realm, 0) });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

/** Shows the count it read on its first render, while watching the box, so it renders again. */
const Frozen = () => {
  const result = useNode(Counter).result;
  useValue(result.count);
  const first = useRef(Source.peek(result.count));
  useProbe("frozen", [sourceValue("count", result.count, first.current)]);
  return <>{first.current}</>;
};

/** Shows the count read untracked: it never renders again on its own. */
const Unsubscribed = ({ probe }: { readonly probe: string }) => {
  const result = useNode(Counter).result;
  const count = Source.peek(result.count);
  useProbe(probe, [sourceValue("count", result.count, count)]);
  return <>{count}</>;
};

const Subscribed = ({ probe }: { readonly probe: string }) => {
  const result = useNode(Counter).result;
  const count = useValue(result.count);
  useProbe(probe, [sourceValue("count", result.count, count)]);
  return <>{count}</>;
};

const broken = (id: string, run: Scenario["run"]): Scenario => ({
  id,
  clauses: ["R4"],
  title: `broken on purpose for ${id}`,
  run,
});

const failedChecks = async (scenario: Scenario): Promise<ReadonlyArray<string>> => {
  const result = await runScenario(host, scenario);
  return [...new Set(result.failures.map((failure) => failure.check))];
};

describe("every conformance check can fail", () => {
  test("V2 fails when a commit shows a value the store no longer holds", async () => {
    const checks = await failedChecks(
      broken("V2 at commit", async (t) => {
        await t.mount(<Frozen />);
        const result = t.valueOf(t.runtime.handle(Counter));
        await t.step(() => Realm.update(t.realm, (_read, write) => write(result.count, 1)));
      })
    );
    expect(checks).toEqual(["V2", "V6"]);
  });

  test("V2 fails when a commit leaves a reader on an older snapshot beside one that shows the new", async () => {
    const result = await runScenario(
      host,
      broken("V2 tear", async (t) => {
        await t.mount(
          <>
            <Subscribed probe="subscribed" />
            <Unsubscribed probe="unsubscribed" />
          </>
        );
        const value = t.valueOf(t.runtime.handle(Counter));
        await t.step(() => Realm.update(t.realm, (_read, write) => write(value.count, 1)));
      })
    );
    const tear = result.failures.find(
      (failure) => failure.check === "V2" && failure.message.includes("end of commit")
    );
    expect(tear?.message).toContain("unsubscribed still shows count 0");
  });

  test("V6 fails when a reader is left on an older value once nothing is in flight", async () => {
    const checks = await failedChecks(
      broken("V6", async (t) => {
        await t.mount(<Unsubscribed probe="alone" />);
        const value = t.valueOf(t.runtime.handle(Counter));
        await t.step(() => Realm.update(t.realm, (_read, write) => write(value.count, 1)));
      })
    );
    expect(checks).toEqual(["V6"]);
  });

  test("V1 fails when an incarnation started two acquires", async () => {
    const checks = await failedChecks(
      broken("V1", async (t) => {
        await t.mount(<Subscribed probe="count" />);
        const events = t.recorder.events;
        const index = events.findIndex((event) => event._tag === "AcquireStarted");
        const started = events[index] as
          | Extract<Frond.RuntimeEvent, { readonly _tag: "AcquireStarted" }>
          | undefined;
        if (started !== undefined) {
          // The same start again, before its end: a second acquire of one incarnation.
          events.splice(index + 1, 0, { ...started, job: started.job + 1000 });
          const ended = events.find((event) => event._tag === "AcquireEnded");
          if (ended !== undefined) {
            events.push({ ...ended, job: started.job + 1000 } as Frond.RuntimeEvent);
          }
        }
      })
    );
    expect(checks).toEqual(["V1"]);
  });

  test("V7 fails when an acquire never ends though no gate holds it", async () => {
    class Stuck extends Frond.Node(
      {
        name: "Stuck",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.never;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const checks = await failedChecks(
      broken("V7", async (t) => {
        const Shown = () => <>{useNode(Stuck).result}</>;
        await t.mount(<Shown />);
      })
    );
    expect(checks).toEqual(["V7"]);
  });

  test("V10 fails when a boundary catches a failure no hook threw", async () => {
    const checks = await failedChecks(
      broken("V10", async (t) => {
        const Throws = (): ReactNode => {
          Frond.Outcome.getOrThrow({ _tag: "Failure", error: "made up" });
          return null;
        };
        await t.mount(<Throws />);
      })
    );
    expect(checks).toEqual(["V10"]);
  });

  test("V11 fails when something still observes a handle after unmount", async () => {
    let release: () => void = () => undefined;
    const checks = await failedChecks(
      broken("V11", async (t) => {
        const Holds = () => {
          const result = useNode(Counter).result;
          useEffect(() => {
            release = Source.observe(result.count);
          }, [result]);
          return <Subscribed probe="count" />;
        };
        await t.mount(<Holds />);
      })
    );
    release();
    expect(checks).toEqual(["V11"]);
  });

  test("V12 fails when something logs an error", async () => {
    const checks = await failedChecks(
      broken("V12", async (t) => {
        const Logs = () => {
          const [logged] = useState(() => {
            console.error("a logged error");
            return true;
          });
          return <>{String(logged)}</>;
        };
        await t.mount(<Logs />);
      })
    );
    expect(checks).toEqual(["V12"]);
  });

  test("a scenario's own assertion fails as expect", async () => {
    const checks = await failedChecks(
      broken("expect", async (t) => {
        t.check("one is two", 1, 2);
      })
    );
    expect(checks).toEqual(["expect"]);
  });
});
