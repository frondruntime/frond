// Scenarios for R7 to R9: a render's throw reaches the nearest boundary as the object thrown, a
// reset boundary renders its children afresh, and a provider's new runtime reaches its readers.
import { Frond } from "@frondruntime/core";
import { Realm, Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { useState } from "react";
import { FrondProvider, useHandle, useNode } from "../../../src/index";
import {
  type Caught,
  nodeValue,
  ProbeBoundary,
  type Scenario,
  sourceValue,
  useProbe,
} from "../kit";
import { deskOf, ledgerOf } from "./reads";

const tagOf = (caught: Caught | undefined): unknown =>
  (caught?.outcome as { readonly _tag?: string } | undefined)?._tag;

export const failureScenarios: ReadonlyArray<Scenario> = [
  {
    id: "K24",
    clauses: ["R7"],
    title:
      "A failed node reaches each boundary, and handleOf and Frond.Report.from answer for every reader",
    run: async (t) => {
      class Desk extends Frond.Node(
        {
          name: "Desk",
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
      const Seats = () => <>{useNode(Desk).result}</>;
      await t.mount(
        <>
          <ProbeBoundary name="one">
            <Seats />
          </ProbeBoundary>
          <ProbeBoundary name="two">
            <Seats />
          </ProbeBoundary>
        </>
      );
      const caught = t.recorder.caught;
      t.check("each boundary caught once", caught.map((entry) => entry.boundary).sort(), [
        "one",
        "two",
      ]);
      t.check(
        "as the failure",
        caught.map((entry) => entry.outcome),
        [
          { _tag: "Failure", error: "broken" },
          { _tag: "Failure", error: "broken" },
        ]
      );
      t.check(
        "handleOf answers the node's handle for each",
        caught.every((entry) => entry.handle === t.runtime.handle(Desk)),
        true
      );
      t.check(
        "the report names the node",
        caught.map((entry) => (entry.report as Frond.Report | undefined)?.node?.name),
        ["Desk", "Desk"]
      );
      t.check("acquires", t.acquires("Desk"), 1);
    },
  },
  {
    id: "K25",
    clauses: ["R7"],
    title: "A died acquire reaches the boundary as a Defect, not a failure",
    run: async (t) => {
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<never>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.die(new Error("socket closed"));
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const Seats = () => <>{useNode(Desk).result}</>;
      await t.mount(<Seats />);
      t.check("caught once, as a Defect", t.recorder.caught.map(tagOf), ["Defect"]);
      t.check("handleOf answers", t.recorder.caught[0]?.handle === t.runtime.handle(Desk), true);
    },
  },
  {
    id: "K26",
    clauses: ["R7"],
    title: "An acquire that times out while suspended reaches the boundary as TimedOut",
    run: async (t) => {
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<never>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.never;
            },
            { timeout: "30 millis" }
          ),
        }
      ) {}
      const Seats = () => <>{useNode(Desk).result}</>;
      await t.mount(<Seats />);
      await t.wait(80);
      const [caught] = t.recorder.caught;
      t.check("caught once", t.recorder.caught.length, 1);
      t.check(
        "as TimedOut",
        (caught?.outcome as { readonly error?: { readonly _tag?: string } } | undefined)?.error
          ?._tag,
        "TimedOut"
      );
    },
  },
  {
    id: "K27",
    clauses: ["R7"],
    title: "A stop while suspended reaches the boundary once",
    run: async (t) => {
      class Desk extends Frond.Node(
        {
          name: "Desk",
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
      const Seats = () => <>{useNode(Desk).result}</>;
      await t.mount(<Seats />);
      await t.run(t.runtime.stop);
      t.check(
        "caught once, as Stopped",
        t.recorder.caught.map((entry) => entry.outcome),
        [{ _tag: "Interrupted", reason: "Stopped" }]
      );
      t.check("no retry handle for a stop", t.recorder.caught[0]?.handle, undefined);
    },
  },
  {
    id: "K28",
    clauses: ["R8"],
    title: "A retry then a reset recovers the tree; a reset with no retry acquires nothing",
    run: async (t) => {
      let attempts = 0;
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<string>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              attempts += 1;
              if (attempts === 1) {
                return yield* Effect.fail("broken" as const);
              }
              return `desk ${attempts}`;
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const Seats = ({ probe }: { readonly probe: string }) => {
        const value = useNode(Desk).result;
        useProbe(probe, [nodeValue(useHandle(Desk), value)]);
        return <>{value}</>;
      };
      await t.mount(<Seats probe="seats" />);
      t.check("caught the failure", t.recorder.caught.length, 1);
      await t.reset("root");
      t.check("a reset alone acquires nothing", t.acquires("Desk"), 1);
      t.check("and the failure stands", t.recorder.caught.length, 2);
      await t.run(t.runtime.handle(Desk).retry);
      await t.reset("root");
      t.check("the retry's value shows", t.showing("seats"), "desk 2");
      t.check("acquires", t.acquires("Desk"), 2);
    },
  },
  {
    id: "K29",
    clauses: ["R9"],
    title: "The host hands the provider a new runtime and the tree acquires from it",
    run: async (t) => {
      const defineDesk = (seats: string) => deskOf("Desk", [], () => seats);
      const before = defineDesk("before");
      const after = defineDesk("after");
      const next = Effect.runSync(
        Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() })
      );
      let reload: () => void = () => undefined;
      const Host = () => {
        const [reloaded, setReloaded] = useState(false);
        reload = () => setReloaded(true);
        const Desk = reloaded ? after : before;
        return (
          <FrondProvider runtime={reloaded ? next : t.runtime}>
            <Shown Desk={Desk} />
          </FrondProvider>
        );
      };
      const Shown = ({ Desk }: { readonly Desk: typeof before }) => {
        const value = useNode(Desk).result;
        useProbe("desk", [nodeValue(useHandle(Desk), value)]);
        return <>{value}</>;
      };
      await t.mount(<Host />);
      t.check("the first runtime's value shows", t.showing("desk"), "before");
      await t.step(() => reload());
      await t.run(t.runtime.stop);
      t.check("the new runtime's value shows", t.showing("desk"), "after");
      t.check("nothing reached a boundary", t.recorder.caught.length, 0);
      await t.run(next.stop);
    },
  },
  {
    id: "K30",
    clauses: ["R9", "R3"],
    title: "Two components with params written inline each ask once, and the later lands",
    run: async (t) => {
      const Ledger = ledgerOf();
      await t.run(t.runtime.handle(Ledger).read);
      const PageShown = ({ page, probe }: { readonly page: number; readonly probe: string }) => {
        const result = useNode(Ledger, Frond.Key.none, { page }).result;
        const shown = useValue(result.page);
        useProbe(probe, [sourceValue("page", result.page, shown)]);
        return <>{shown}</>;
      };
      await t.mount(
        <>
          <PageShown page={2} probe="two" />
          <PageShown page={3} probe="three" />
        </>
      );
      t.check("the later ask lands", Source.peek(t.runtime.handle(Ledger).params), { page: 3 });
      t.check("both show it", [t.showing("two"), t.showing("three")], [3, 3]);
      t.check("each asked at most once", t.calls("Ledger", "refresh") <= 2, true);
    },
  },
];
