// A node's name names it in tools and messages, so the factory refuses one that is empty or holds
// whitespace when the class is defined.
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Frond } from "../src/index";
import { host, run } from "./runtime/runtimeTestFixtures";

const define = (name: string) =>
  Frond.Node(
    {
      name,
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
  );

describe("a node's name", () => {
  test("may be any non-empty text without whitespace", () => {
    expect(() => define("Wallet")).not.toThrow();
    expect(() => define("wallet/balance:v2")).not.toThrow();
  });

  test.each([
    "",
    " ",
    "Wallet ",
    " Wallet",
    "My Wallet",
    "Wallet\tBalance",
    "Wallet\n",
  ])("is refused when it is %j", (name) => {
    expect(() => define(name)).toThrow(
      new TypeError(
        `frond: node name ${JSON.stringify(name)} must be non-empty and contain no whitespace`
      )
    );
  });

  test("is refused when it is not a string", () => {
    expect(() => define(42 as unknown as string)).toThrow(
      new TypeError("frond: node name 42 must be a string")
    );
  });
});

describe("a node's name, read once", () => {
  test("refuses Unicode NEXT LINE, which is whitespace", () => {
    expect(() => define("Ledger\u0085Archive")).toThrow(TypeError);
  });

  test("names the node with the value the check read", async () => {
    let reads = 0;
    class Ledger extends Frond.Node(
      {
        get name() {
          reads += 1;
          return reads === 1 ? "Ledger" : "Ledger Archive";
        },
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
    const { runtime } = host();
    expect((await run(runtime.handle(Ledger).read)).name).toBe("Ledger");
  });
});
