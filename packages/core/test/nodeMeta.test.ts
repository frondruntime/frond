// A node's meta: a host's bag Frond keeps beside the class and reads nothing inside. These tests
// run where no host declared `NodeMeta`, so the spec refuses a bag in its type; a host's typing is
// `host-meta/hostMeta.test.ts`, which compiles as its own project.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../src/index";
import { host, run } from "./runtime/runtimeTestFixtures";

const bag = { kind: "service", owner: "payments" } as const;

class Ledger extends Frond.Node(
  {
    name: "Ledger",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<unknown>(),
    // @ts-expect-error No host declared `NodeMeta`, so a node takes no bag.
    meta: bag,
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

class Clock extends Frond.Node(
  {
    name: "Clock",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(0);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

describe("a node's meta", () => {
  test("metaOf answers the bag a node declared, and undefined when it declared none", () => {
    expect(Frond.metaOf(Ledger)).toBe(bag);
    expect(Frond.metaOf(Clock)).toBeUndefined();
  });

  test("a class that extends a node answers its bag", () => {
    class Audited extends Ledger {}
    expect(Frond.metaOf(Audited)).toBe(bag);
  });

  test("a bag that is not an object is refused when the node is defined", () => {
    for (const meta of [null, "service", 1]) {
      expect(() =>
        Frond.Node(
          {
            name: "Bad",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<unknown>(),
            // @ts-expect-error No host declared `NodeMeta`.
            meta,
          },
          {
            acquire: Frond.Acquire(
              function* () {
                return yield* Effect.succeed(0);
              },
              { timeout: "unbounded" }
            ),
          }
        )
      ).toThrow(new TypeError("frond: node Bad declares a meta that is not an object"));
    }
  });

  test("the bag stays out of the runtime's inspection and events", async () => {
    const events: Array<Frond.RuntimeEvent> = [];
    const sink: Frond.Sink = {
      name: "recorder",
      receive: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    };
    const { runtime, failures } = host(Realm.make(), [sink]);
    expect(await run(runtime.handle(Ledger).read)).toBeInstanceOf(Ledger);
    const inspection = runtime.inspect();
    await run(runtime.stop);
    expect(failures).toEqual([]);
    expect(events.length).toBeGreaterThan(0);
    const seen = JSON.stringify([inspection, events]);
    expect(seen).toContain("Ledger");
    expect(seen).not.toContain("payments");
  });
});
