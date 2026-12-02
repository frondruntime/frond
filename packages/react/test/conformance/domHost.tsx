// The React DOM host. On a test DOM such as happy-dom it drives work with React's `act`, which
// flushes what a real host spreads over tasks; in a real browser it lets real tasks run, so the
// browser's own scheduling is what the scenario meets.
import { act, type ReactNode, version } from "react";
import { createRoot } from "react-dom/client";
import type { Capability, Host, HostRoot } from "./kit";

const features: ReadonlyArray<Capability> = [
  "transition",
  "deferredValue",
  "activity",
  "actionState",
  "optimistic",
  "strictMode",
  "multipleRoots",
];

/** The text a user sees: React hides content it suspended again rather than removing it. */
const shown = (node: Node): string => {
  if (node instanceof HTMLElement && node.style.display === "none") {
    return "";
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }
  return Array.from(node.childNodes, shown).join("");
};

/** Lets queued microtasks and a few later tasks run. */
const tasks = async (count: number): Promise<void> => {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

export interface DomHostOptions {
  /** The host's name in a report. */
  readonly name: string;
  /** The DOM under React, for the report: `happy-dom`, `Chromium 141`. */
  readonly dom: string;
  /** `act` on a test DOM, `tasks` in a real browser. */
  readonly drive: "act" | "tasks";
}

export const domHost = ({ name, dom, drive }: DomHostOptions): Host => {
  const step = (change: () => void | Promise<void>): Promise<void> =>
    drive === "act"
      ? act(async () => {
          await change();
          await tasks(2);
        })
      : (async () => {
          await change();
          // A real browser clamps chained timers and Frond hops through later tasks, so a step
          // lets real time pass rather than counting tasks.
          await new Promise<void>((resolve) => setTimeout(resolve, 15));
        })();
  return {
    name,
    renderer: `react-dom ${version} on ${dom}`,
    // `act` renders to the end without yielding, so only a real browser slices a long render.
    offers: new Set<Capability>(drive === "act" ? features : [...features, "timeSlicing"]),
    Text: ({ children }) => <span>{children}</span>,
    View: ({ children }) => <div>{children}</div>,
    createRoot: (noise): HostRoot => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container, {
        onCaughtError: () => undefined,
        onUncaughtError: (error) => noise("uncaught", error),
        onRecoverableError: (error) => noise("recoverable", error),
      });
      return {
        render: async (tree: ReactNode) => {
          root.render(tree);
        },
        unmount: async () => {
          root.unmount();
          container.remove();
        },
        text: () => shown(container),
      };
    },
    step,
    quietMs: drive === "act" ? 0 : 400,
    wait: (ms) =>
      drive === "act"
        ? act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
        : new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
};
