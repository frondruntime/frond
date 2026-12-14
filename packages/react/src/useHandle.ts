// A node's handle in a render, for the work a component does with it outside the render: calling
// an operation, refreshing, evicting. It starts no read and watches nothing, so a component that
// only acts on a node neither suspends for it nor renders again when it changes.
import type { Frond } from "@frondruntime/core";
import { useRuntime } from "./provider";

/**
 * The handle of a node in the nearest `FrondProvider`'s runtime, at its key when it declares one:
 * `useHandle(Orders, { shopId })`. The same handle on every render with an equal key, so a key
 * written inline names the same handle. Starts no read and watches nothing; watch a piece of the
 * handle with sorus-react's `useValue`.
 */
export const useHandle = <
  A,
  E,
  Ops,
  K,
  P,
  R,
  V extends Frond.ValidityPolicy,
  I extends object,
  G extends K = K,
>(
  node: Frond.NodeClass<A, E, Ops, K, P, R, V> & (new () => I),
  ...key: Frond.ExactKeyArguments<K, G>
): Frond.Handle<I, E, Ops, P, R, V> =>
  // The given key was checked against `K` above, so the runtime takes it as a key of `K`.
  useRuntime().handle(node, ...(key as Frond.KeyArguments<K> as Frond.ExactKeyArguments<K, K>));
