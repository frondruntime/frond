import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { nodeAt, nodeName } from "@frondruntime/core/adapter";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";

class Shelf extends Frond.Node(
  {
    name: "Shelf.main",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(3);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

describe("nodeName", () => {
  test("answers the declared name, which inspection and events carry, not the class's", () => {
    expect(nodeName(Shelf)).toBe("Shelf.main");
    expect(Shelf.name).toBe("Shelf");
  });
});

class OtherShelf extends Frond.Node(
  {
    name: "Shelf.other",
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

describe("nodeAt", () => {
  test("answers the class of the instance with an ordinal", async () => {
    const runtime = await Effect.runPromise(Testing.start());
    try {
      await Effect.runPromise(runtime.handle(Shelf).read);
      await Effect.runPromise(runtime.handle(OtherShelf).read);
      const [first, second] = runtime.inspect();
      expect(nodeAt(runtime, first?.instance ?? 0)).toBe(Shelf);
      expect(nodeAt(runtime, second?.instance ?? 0)).toBe(OtherShelf);
      expect(nodeAt(runtime, 99)).toBeUndefined();
    } finally {
      await Effect.runPromise(runtime.stop);
    }
  });
});
