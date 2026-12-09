// A node's name names one class in a runtime: tools and events tell nodes apart by it, so a second
// class under a name the runtime already named throws its `TypeError` where it is named, and a
// fake, which runs in place of its original, keeps the original's name without a clash.
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { errorOf, host, run } from "./runtimeTestFixtures";

const walletOf = (balance: number) =>
  class Wallet extends Frond.Node(
    {
      name: "Wallet",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(balance);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

const clash = new TypeError("frond: two node classes are named Wallet in one runtime");

describe("a node's name in a runtime", () => {
  test("names one class: a second class under it throws from handle", async () => {
    const { runtime, failures } = host();
    const Wallet = walletOf(1);
    expect((await run(runtime.handle(Wallet).read)).result).toBe(1);
    expect(() => runtime.handle(walletOf(2))).toThrow(clash);
    expect((await run(runtime.handle(Wallet).read)).result).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is claimed by the first handle, before any read", () => {
    const { runtime } = host();
    runtime.handle(walletOf(1));
    expect(() => runtime.handle(walletOf(2))).toThrow(clash);
  });

  test("is one runtime's: another runtime may name another class with it", async () => {
    const first = host();
    const second = host();
    expect((await run(first.runtime.handle(walletOf(1)).read)).result).toBe(1);
    expect((await run(second.runtime.handle(walletOf(2)).read)).result).toBe(2);
  });

  test("a dependency under a clashing name answers the read a Defect with its TypeError", async () => {
    const { runtime, failures } = host();
    const bodies: Array<string> = [];
    runtime.handle(walletOf(1));
    const Other = walletOf(2);
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ wallet: Frond.Dependency.on(Other) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push("Desk");
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await errorOf(runtime.handle(Desk).read);
    expect(error._tag === "Defect" && error.defect).toEqual(clash);
    expect(bodies).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a fake keeps its original's name, with no clash", async () => {
    const Wallet = walletOf(1);
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Wallet, walletOf(5))] })
    );
    expect((await run(runtime.handle(Wallet).read)).result).toBe(5);
  });
});
