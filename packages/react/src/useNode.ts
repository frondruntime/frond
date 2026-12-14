// A node's value in a render. The component watches the handle's state through sorus-react's
// `useValues`, so a commit renders it again. While the node is `Idle` or `Pending` it suspends
// through React's `use` on the read kept beside the handle (see `reads.ts`), which the render
// starts when there is none: a hidden `Activity` pre-render starts it too, so the node is warm
// when the tree is shown. A `Failed` or a `Defect` state, and a kept answer, such as `Stopped`,
// are thrown for the nearest error boundary.
import type { Frond } from "@frondruntime/core";
import type { ExactNodeArguments, NodeArguments } from "./params";
import { useWatchedNode } from "./useWatchedNode";
import { findValue, waitValue } from "./value";

/**
 * The value of a node in the nearest `FrondProvider`'s runtime, at its key when it declares one:
 * `useNode(Orders, { shopId })`. A key written inline names the same instance on every render.
 * A node that declares params and a refresh takes the whole params after its key, or
 * `Frond.Params.keep` to read the params it holds: `useNode(Orders, { shopId }, { page, filter })`;
 * one without a key takes them after `Frond.Key.none`: `useNode(Settings, Frond.Key.none,
 * { theme })`. Suspends while the node acquires, starting the acquire when it is `Idle`, and
 * renders again on every commit; params whose params text changes later refresh the node without
 * suspending. Throws on purpose for the nearest error boundary: a `Failed` node as
 * `Frond.Outcome.getOrThrow` throws its `Failure`, a `Defect` node as it throws that `Defect`, a
 * read interrupted for a reason other than an evict, such as the runtime's stop, as it throws that
 * `Interrupted`, and params that are not plain data as the `TypeError` their refresh dies with. A
 * refresh's failure is not thrown: the handle's `refreshState` holds it. Each mount reads a node
 * whose value may go stale once it is `Ready`, so a stale value renders at once and starts its
 * one refresh.
 */
export const useNode = <A, E, Ops, K, P, R, I extends object, G extends K = K>(
  node: Frond.NodeClass<A, E, Ops, K, P, R> & (new () => I),
  ...args: ExactNodeArguments<K, NoInfer<P>, NoInfer<R>, G>
): I => {
  // The React Compiler takes no spread in a hook's arguments, so the arguments go as one array.
  const { watched, wanted, state, refreshDefect } = useWatchedNode(
    node,
    args as unknown as NodeArguments<K, P, R>
  );
  if (refreshDefect !== undefined) {
    throw refreshDefect.defect;
  }
  return waitValue(findValue({ watched, wanted, state }));
};
