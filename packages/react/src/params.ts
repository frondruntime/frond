// A node's params in the React hooks. A node that declares params and a refresh takes the whole
// params after its key, `useNode(Orders, { shopId }, { page, filter })`, after `Frond.Key.none` when
// it has no key, or `Frond.Params.keep` in their place to read the params the node holds. On an
// `Idle` node the read the hooks start is the refresh itself, which acquires with those params: one
// fetch. Once the node has a value, an effect after commit compares the params with the node's by
// their params text, on mount, whenever that text changes, and when the node becomes `Ready`, and
// calls the refresh only when the text differs; the component keeps rendering the value it has.
// A hook of several nodes does so for each node apart.
// Frond memoizes nothing and asks no author to: params written inline cost one params text per
// render and refresh nothing. The params are the instance's, shared by every component that names
// it: two components that ask for different params each refresh when their own params change, and
// the later one lands.
import type { Frond } from "@frondruntime/core";
import { paramsText } from "@frondruntime/core/adapter";
import { Effect } from "effect";
import { useEffect, useRef, useState } from "react";
import { type Died, diedOf, type Watched } from "./reads";

/**
 * What a hook takes after the node: its key, when it declares one, and the whole params or
 * `Frond.Params.keep`, when it declares params and a refresh. A node without a key that declares
 * params and a refresh takes `Frond.Key.none` in the key's place.
 */
export type NodeArguments<K, P, R> = [P] extends [undefined]
  ? Frond.KeyArguments<K>
  : [R] extends [undefined]
    ? Frond.KeyArguments<K>
    : [K] extends [undefined]
      ? [key: typeof Frond.Key.none, params: P | typeof Frond.Params.keep]
      : [key: K, params: P | typeof Frond.Params.keep];

/**
 * What a hook takes after the node, with the key given as `G`: the key refuses a field the node's
 * key type does not declare.
 */
export type ExactNodeArguments<K, P, R, G> = [P] extends [undefined]
  ? Frond.ExactKeyArguments<K, G>
  : [R] extends [undefined]
    ? Frond.ExactKeyArguments<K, G>
    : [K] extends [undefined]
      ? [key: typeof Frond.Key.none, params: P | typeof Frond.Params.keep]
      : [key: Frond.ExactGivenKey<K, G>, params: P | typeof Frond.Params.keep];

/** The params text of params, or `undefined` when they are not plain data. */
const textOf = (params: unknown): string | undefined => {
  try {
    return paramsText(params);
  } catch {
    // The refresh refuses them with the `TypeError` the render throws.
    return undefined;
  }
};

/** What a render committed for a node: its state, its params, and its refresh state. */
export interface Committed {
  readonly state: Frond.State<unknown, unknown>;
  readonly params: unknown;
  readonly refreshState: Frond.RefreshState<unknown>;
}

/** A node whose params a render asks for: its handle, the params, and what the render committed. */
export interface ParamsAsk {
  readonly handle: Watched;
  /** The params the component asks for; `undefined` for a node without them, or for `keep`. */
  readonly wanted: unknown;
  readonly committed: Committed;
}

/** What a node last asked with: its instance, its readiness, and its params text. */
interface Asked {
  readonly handle: Watched;
  readonly ready: boolean;
  readonly text: unknown;
}

/**
 * Refreshes each `Ready` node after commit when the component's params differ from the node's, and
 * answers the defect a refresh died of first, such as the `TypeError` of params that are not plain
 * data, for the render to throw. A refresh's failure is not answered: the handle's `refreshState`
 * holds it. The nodes keep their order from render to render.
 */
export const useParamsRefresh = (asks: ReadonlyArray<ParamsAsk>): Died | undefined => {
  const [defect, setDefect] = useState<Died | undefined>(undefined);
  // What each node last asked with, by its index in `asks`: its instance, its readiness, and its
  // params text. Each node asks again only when one of the three changed, not when another one's
  // refresh lands, nor when another node of the same render changed.
  const asked = useRef<ReadonlyArray<Asked>>([]);
  useEffect(() => {
    const now = asks.map(({ handle, wanted, committed }, index): Asked => {
      // Params written inline, a new object on every render, ask only when their data changes.
      // Params that are not plain data have no text and follow their identity: their refresh dies
      // with the `TypeError` the render throws.
      const text = wanted === undefined ? undefined : (textOf(wanted) ?? wanted);
      const ready = committed.state._tag === "Ready";
      const last = asked.current[index];
      if (
        last !== undefined &&
        Object.is(last.handle, handle) &&
        last.ready === ready &&
        Object.is(last.text, text)
      ) {
        return last;
      }
      // A refresh in flight may aim elsewhere, so it counts as a change: a refresh that aims at
      // the params already in flight joins it.
      if (
        wanted !== undefined &&
        handle.refresh !== undefined &&
        ready &&
        (committed.refreshState._tag === "Running" || text !== textOf(committed.params))
      ) {
        void Effect.runPromiseExit(handle.refresh(wanted)).then((exit) => {
          const died = diedOf(exit);
          if (died !== undefined) {
            setDefect((held) => held ?? died);
          }
        });
      }
      return { handle, ready, text };
    });
    asked.current = now;
  });
  // A hidden Activity, and StrictMode's simulated unmount, run this cleanup, so every node asks for
  // its own params again once shown, after another component may have moved them meanwhile.
  useEffect(
    () => () => {
      asked.current = [];
    },
    []
  );
  return defect;
};
