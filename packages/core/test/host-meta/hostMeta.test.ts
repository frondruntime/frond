// A host's declaration of `NodeMeta` types every node in its program, so this file compiles as its
// own project, `tsconfig.host-meta.json`, and imports nothing that defines a node without a bag.
import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

declare module "@frondruntime/core" {
  interface NodeMeta {
    readonly kind: "service" | "resource";
    readonly boundary?: "sealed" | "leaf";
  }
}

const settings = {
  key: Frond.Key.singleton(),
  result: Frond.Result.type<number>(),
} as const;

const behavior = {
  acquire: Frond.Acquire(
    function* () {
      return yield* Effect.succeed(1);
    },
    { timeout: "unbounded" }
  ),
};

class Rates extends Frond.Node(
  {
    name: "Rates",
    meta: { kind: "service", boundary: "sealed" },
    ...settings,
  },
  behavior
) {}

describe("a host's NodeMeta", () => {
  test("types the bag a node declares and the bag metaOf answers", () => {
    const kind: "service" | "resource" | undefined = Frond.metaOf(Rates)?.kind;
    expect(kind).toBe("service");
    expect(Frond.metaOf(Rates)).toEqual({ kind: "service", boundary: "sealed" });
  });

  test("refuses a value outside a declared field's type", () => {
    class Desk extends Frond.Node(
      {
        name: "Desk",
        // @ts-expect-error `kind` is the host's union.
        meta: { kind: "facade" },
        ...settings,
      },
      behavior
    ) {}
    expect<unknown>(Frond.metaOf(Desk)).toEqual({ kind: "facade" });
  });

  test("makes the bag required once a declared field is", () => {
    // @ts-expect-error `kind` is required, so every node declares a bag.
    class Bare extends Frond.Node({ name: "Bare", ...settings }, behavior) {}
    expect(Frond.metaOf(Bare)).toBeUndefined();
  });
});

test("takes a callable bag that meets the host's declaration", () => {
  const meta = Object.assign(() => "Ledger", { kind: "service" } as const);
  class Ledger extends Frond.Node({ name: "Ledger", meta, ...settings }, behavior) {}
  expect(Frond.metaOf(Ledger)).toBe(meta);
});
