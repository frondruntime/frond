// A node's state in a render, for a component that shows its loading and its failure itself. It
// neither suspends nor throws the node's failure: it answers the state. An effect after commit
// starts the read an `Idle` node needs, sharing the one kept beside the handle with `useNode` (see
// `reads.ts`), so a hidden `Activity`, whose effects do not run, starts nothing. A read the node's
// evict interrupted is started again while the component stays mounted.
import type { Frond } from "@frondruntime/core";
import { useEffect, useEffectEvent, useState } from "react";
import type { ExactNodeArguments, NodeArguments } from "./params";
import { forgetKept, isStopped, type ReadAnswer, readOf, throwKept, type Watched } from "./reads";
import { useWatchedNode } from "./useWatchedNode";

/**
 * The state of a node in the nearest `FrondProvider`'s runtime, at its key when it declares one:
 * `useNodeRead(Orders, { shopId })`, taking params, `Frond.Params.keep`, and `Frond.Key.none` as
 * `useNode` does. Starts the
 * acquire of an `Idle` node after commit and renders again on every commit, answering `Idle`,
 * `Pending`, `Ready`, `Failed`, or `Defect` without suspending. Throws only what no state says: a
 * read answered `Stopped`, as `Frond.Outcome.getOrThrow` throws that `Interrupted`, and a read or a
 * refresh that died, such as on params that are not plain data, as its defect. A read interrupted
 * another way leaves the node `Idle` and starts no other read until the node leaves `Idle`.
 */
export const useNodeRead = <A, E, Ops, K, P, R, I extends object, G extends K = K>(
  node: Frond.NodeClass<A, E, Ops, K, P, R> & (new () => I),
  ...args: ExactNodeArguments<K, NoInfer<P>, NoInfer<R>, G>
): Frond.State<I, E> => {
  // The React Compiler takes no spread in a hook's arguments, so the arguments go as one array.
  const { watched, wanted, state, refreshDefect } = useWatchedNode(
    node,
    args as unknown as NodeArguments<K, P, R>
  );
  // The params a read starts with are the latest committed, so params written inline, a new
  // object on every render, start no read of their own.
  const paramsToRead = useEffectEvent(() => wanted);
  const [answered, setAnswered] = useState<
    { readonly handle: Watched; readonly answer: ReadAnswer } | undefined
  >(undefined);
  useEffect(() => {
    if (state._tag !== "Idle") {
      forgetKept(watched);
      setAnswered(undefined);
      return undefined;
    }
    let mounted = true;
    // A read an evict interrupted leaves the node `Idle`, so the component reads again while it
    // stays mounted and the node stays `Idle`.
    const demand = (): void => {
      void Promise.resolve(readOf(watched, paramsToRead(), false)).then((answer) => {
        if (!mounted) {
          return;
        }
        if (answer._tag === "Evicted") {
          demand();
          return;
        }
        setAnswered({ handle: watched, answer });
      });
    };
    demand();
    return () => {
      mounted = false;
    };
  }, [watched, state]);
  if (refreshDefect !== undefined) {
    throw refreshDefect.defect;
  }
  // The answer is cleared once the node leaves `Idle`, so one still set is this stay's.
  if (
    state._tag === "Idle" &&
    answered?.handle === watched &&
    (answered.answer._tag === "Died" ||
      (answered.answer._tag === "Interrupted" && isStopped(answered.answer)))
  ) {
    throwKept(answered.answer);
  }
  return state;
};
