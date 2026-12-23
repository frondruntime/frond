import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { guardEachTest } from "./reactTestFixtures";

guardEachTest();

class Leaf extends Frond.Node(
  { name: "Leaf", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("leaf");
      },
      { timeout: "unbounded" }
    ),
  }
) {}

const client = (name: string) =>
  class extends Frond.Node(
    {
      name,
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
      dependencies: Frond.Dependencies(() => ({ leaf: Frond.Dependency.on(Leaf) })),
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          return yield* Effect.succeed(context.dependencies.leaf.result);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {};

const Client = client("Client");
const OtherClient = client("OtherClient");

class FakeClient extends Frond.Node(
  { name: "FakeClient", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("offline");
      },
      { timeout: "unbounded" }
    ),
  }
) {}

const Child = ({ node }: { readonly node: Frond.NodeBase<string> }) => <span>{node.result}</span>;

test.each([
  ["real to replaced", "real", "replaced"],
  ["replaced to real", "replaced", "real"],
  ["replaced to a different fake", "replaced", "ready"],
] as const)("React development render logging accepts a prop swap from %s", async (_, before, after) => {
  await using real = await Effect.runPromise(Testing.start());
  await using mocked = await Effect.runPromise(
    Testing.start({
      replace: [
        Frond.Runtime.replace(Client, FakeClient),
        Testing.ready(OtherClient, () => "ready"),
      ],
    })
  );
  const nodes = {
    real: await Effect.runPromise(real.handle(Client).read),
    replaced: await Effect.runPromise(mocked.handle(Client).read),
    ready: await Effect.runPromise(mocked.handle(OtherClient).read),
  };
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(() => root.render(<Child node={nodes[before]} />));
    expect(container.textContent).toBe(nodes[before].result);
    await act(() => root.render(<Child node={nodes[after]} />));
    expect(container.textContent).toBe(nodes[after].result);
  } finally {
    await act(() => root.unmount());
  }
});
