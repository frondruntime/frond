// Hot reload is a runtime replacement by the host, with no API of its own: when a module that
// defines nodes is replaced, the host stops the runtime it started and hands `FrondProvider` a
// runtime started anew, and the tree reads its nodes from that one. The new runtime is handed over
// before the old one stops: a stop under the mounted tree would answer its reads `Stopped`, which
// its boundary catches.
import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { FrondProvider, useNode, useNodeRead } from "../src/index";
import { Boundary, flush, guardEachTest, shown, start } from "./reactTestFixtures";

guardEachTest();

describe("hot reload", () => {
  test("the host stops its runtime and hands the provider a new one; the tree acquires again from it", async () => {
    const released: Array<number> = [];
    let acquires = 0;
    // The module before the reload and the one after it each define their own class.
    const defineDesk = (seats: number) =>
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<number>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              acquires += 1;
              const attempt = acquires;
              yield* Effect.addFinalizer(() => Effect.sync(() => released.push(attempt)));
              return yield* Effect.succeed(seats);
            },
            { timeout: "unbounded" }
          ),
        }
      ) {};
    const App = ({ desk }: { readonly desk: ReturnType<typeof defineDesk> }) => {
      const seats = useNode(desk).result;
      const state = useNodeRead(desk);
      return <p>{`${seats} ${state._tag}`}</p>;
    };

    const container = document.createElement("div");
    document.body.append(container);
    const caught: Array<unknown> = [];
    const root = createRoot(container, {
      onCaughtError: (error) => {
        caught.push(error);
      },
    });
    const render = (runtime: Frond.Runtime, desk: ReturnType<typeof defineDesk>) =>
      act(async () => {
        root.render(
          <FrondProvider runtime={runtime}>
            <Boundary>
              <Suspense fallback={<p>loading</p>}>
                <App desk={desk} />
              </Suspense>
            </Boundary>
          </FrondProvider>
        );
      });

    const before = start();
    await render(before, defineDesk(4));
    await flush();
    expect(shown(container)).toBe("4 Ready");

    // The reload: the new runtime takes the old one's place, then the old one stops, closing what
    // it acquired.
    const after = start();
    await render(after, defineDesk(6));
    await act(() => Effect.runPromise(before.stop));
    await flush();
    expect(shown(container)).toBe("6 Ready");
    expect(released).toEqual([1]);
    expect(acquires).toBe(2);
    expect(caught).toEqual([]);

    await act(async () => root.unmount());
    container.remove();
  });
});
