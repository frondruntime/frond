// What `useNode`, `useNodes`, and `useNodeRead` share: the handle a node's arguments name, the
// params the component asks for, the pieces of the handle the render watches, and the refresh of
// those params.
import { Frond } from "@frondruntime/core";
import { useValues } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { useEffect, useRef } from "react";
import { type NodeArguments, type ParamsAsk, useParamsRefresh } from "./params";
import { useRuntime } from "./provider";
import type { Died, Watched } from "./reads";

/** A node a render watches, named by a hook's arguments. */
export interface WatchedNode<A, E> {
  readonly watched: Watched;
  /** The params the component asks for; `undefined` for a node without them, or for `keep`. */
  readonly wanted: unknown;
  readonly state: Frond.State<A, E>;
}

/** A node class, whatever it declares. */
type ErasedNode = Frond.NodeClass<unknown, unknown, unknown, unknown, unknown, unknown>;

/** A node class and the arguments a hook takes after it, whatever the node declares. */
export type ErasedEntry = readonly [ErasedNode, ...ReadonlyArray<unknown>];

/**
 * The handle a node's arguments name: `Frond.Key.none` names no key, and a node without params
 * takes its key alone, or nothing.
 */
const handleOf = <A, E, Ops, K, P, R, I extends object>(
  runtime: Frond.Runtime,
  node: Frond.NodeClass<A, E, Ops, K, P, R> & (new () => I),
  args: ReadonlyArray<unknown>
) => {
  // Whether the first argument is the key follows from `K`, which no narrowing of the arguments
  // reaches: `Frond.Key.none`, or no argument, leaves no key, and any other first argument is it.
  const key = (args[0] === Frond.Key.none ? [] : args.slice(0, 1)) as Frond.ExactKeyArguments<K, K>;
  return runtime.handle(node, ...key);
};

/** The params a hook's arguments ask for: `Frond.Params.keep` asks for none. */
const wantedOf = (args: ReadonlyArray<unknown>): unknown =>
  args[1] === Frond.Params.keep ? undefined : args[1];

/**
 * Reads each node whose value may go stale as this component comes to show it `Ready`: on mount,
 * and each time the component selects it again after showing another, so a screen that shows a
 * stale value starts the one refresh the value owes, while the value it holds renders at once. A
 * plain rerender of the same node does not read. A read of a `Ready` node answers at once, so it
 * leaves no demand behind; a static node is not read.
 */
const useReadsOnMount = (
  handles: ReadonlyArray<Watched & { readonly validity: object }>,
  states: ReadonlyArray<Frond.State<unknown, unknown> | undefined>
): void => {
  // The handles the last commit showed `Ready`; one not among them is newly shown.
  const shown = useRef(new Set<object>());
  useEffect(() => {
    const showing = new Set<object>();
    handles.forEach((handle, index) => {
      if (states[index]?._tag !== "Ready" || !("invalidate" in handle.validity)) {
        return;
      }
      showing.add(handle);
      if (!shown.current.has(handle)) {
        Effect.runFork(Effect.ignore(handle.read));
      }
    });
    shown.current = showing;
  });
};

/** Watches the node a hook's arguments name. */
export const useWatchedNode = <A, E, Ops, K, P, R, I extends object>(
  node: Frond.NodeClass<A, E, Ops, K, P, R> & (new () => I),
  args: NodeArguments<K, P, R>
): WatchedNode<I, E> & {
  readonly refreshDefect: Died | undefined;
} => {
  const runtime = useRuntime();
  const handle = handleOf(runtime, node, args);
  const watched: Watched = handle;
  const wanted = wantedOf(args);
  const [state, params, refreshState] = useValues([
    handle.state,
    handle.params,
    handle.refreshState,
  ]);
  const refreshDefect = useParamsRefresh([
    { handle: watched, wanted, committed: { state, params, refreshState } },
  ]);
  useReadsOnMount([handle], [state]);
  return { watched, wanted, state, refreshDefect };
};

/**
 * Watches the nodes a list of entries names, each a node class and the arguments a hook takes
 * after it, and answers them in the order of the list, with the defect a refresh of their params
 * died of, for the render to throw.
 */
export const useWatchedNodes = (
  entries: ReadonlyArray<ErasedEntry>
): {
  readonly nodes: ReadonlyArray<WatchedNode<unknown, unknown>>;
  readonly refreshDefect: Died | undefined;
} => {
  const runtime = useRuntime();
  const handles = entries.map(([node, ...args]) => handleOf(runtime, node, args));
  const wanted = entries.map(([, ...args]) => wantedOf(args));
  const states = useValues(handles.map((handle) => handle.state));
  const params = useValues(handles.map((handle) => handle.params));
  const refreshStates = useValues(handles.map((handle) => handle.refreshState));
  const asks = handles.map((handle, index): ParamsAsk => {
    const state = states[index];
    const refreshState = refreshStates[index];
    // `useValues` answers one value for each computed it watches, so every index holds one.
    if (state === undefined || refreshState === undefined) {
      throw new Error("useValues answered fewer values than it watched");
    }
    const watched: Watched = handle;
    return {
      handle: watched,
      wanted: wanted[index],
      committed: { state, params: params[index], refreshState },
    };
  });
  const refreshDefect = useParamsRefresh(asks);
  useReadsOnMount(handles, states);
  return {
    nodes: asks.map(({ handle, wanted, committed }) => ({
      watched: handle,
      wanted,
      state: committed.state,
    })),
    refreshDefect,
  };
};
