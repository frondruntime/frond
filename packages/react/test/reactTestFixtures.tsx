// The harness the React tests share: a runtime and a root per test, torn down after it inside
// `act`, and a test that fails when React logged an error, such as an `act` warning.
import { afterEach, beforeEach, expect } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Deferred, Effect, Exit } from "effect";
import { act, Component, type ReactNode, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FrondProvider } from "../src/index";

/** Renders its children, or `failed` once one of them threw. */
export class Boundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? <p>failed</p> : this.props.children;
  }
}

const roots: Array<Root> = [];
const containers: Array<HTMLElement> = [];
const runtimes: Array<Frond.Runtime> = [];
const logged: Array<unknown> = [];
const consoleError = console.error;

/**
 * Collects what React logs during each test of the file, unmounts its roots and stops its
 * runtimes after it, and fails it when anything was logged.
 */
export const guardEachTest = (): void => {
  beforeEach(() => {
    console.error = (...args: Array<unknown>) => {
      logged.push(args);
    };
  });
  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(() => root.unmount());
    }
    for (const container of containers.splice(0)) {
      container.remove();
    }
    for (const runtime of runtimes.splice(0)) {
      await act(() => Effect.runPromise(runtime.stop));
    }
    console.error = consoleError;
    expect(logged.splice(0)).toEqual([]);
  });
};

/** A runtime the test's teardown stops. */
export const start = (realm: Realm = Realm.make()): Frond.Runtime => {
  const runtime = Effect.runSync(Frond.Runtime.start({ closeTimeout: "unbounded", realm }));
  runtimes.push(runtime);
  return runtime;
};

/** Lets the forked fibers and the scheduler's tasks run for a while. */
export const turns = (): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      for (let index = 0; index < 20; index += 1) {
        yield* Effect.yieldNow;
      }
    })
  );

/** Lets the forked fibers and the scheduler's tasks run for a while, inside `act`. */
export const flush = (): Promise<void> => act(turns);

/** Runs `change`, then lets the work it starts run, in one `act`. */
export const settle = (change: () => void): Promise<void> =>
  act(async () => {
    change();
    await turns();
  });

export const open = (): Deferred.Deferred<void> => Deferred.makeUnsafe<void>();

export const release = (gate: Deferred.Deferred<void>): void => {
  Deferred.doneUnsafe(gate, Exit.void);
};

/** The outcome an error thrown by `Frond.Outcome.getOrThrow` carries. */
export const outcomeOf = (error: unknown): unknown =>
  error instanceof Error && "outcome" in error ? error.outcome : error;

/** The text a user sees: React hides a boundary's content it suspended again rather than removing it. */
export const shown = (node: Node): string => {
  if (node instanceof HTMLElement && node.style.display === "none") {
    return "";
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }
  return Array.from(node.childNodes, shown).join("");
};

/** Mounts a tree under a provider, a boundary, and a `loading` fallback. */
export const mount = async (runtime: Frond.Runtime, children: ReactNode) => {
  // Attached to the document, as a form submits only from a connected element.
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  const caught: Array<unknown> = [];
  const root = createRoot(container, {
    onCaughtError: (error) => {
      caught.push(outcomeOf(error));
    },
  });
  roots.push(root);
  /** Renders the tree again; a new `attempt` resets the boundary. */
  const render = (attempt: number): Promise<void> =>
    act(async () => {
      root.render(
        <FrondProvider runtime={runtime}>
          <Boundary key={attempt}>
            <Suspense fallback={<p>loading</p>}>{children}</Suspense>
          </Boundary>
        </FrondProvider>
      );
    });
  await render(0);
  await flush();
  return { caught, container, render, text: () => shown(container) };
};
