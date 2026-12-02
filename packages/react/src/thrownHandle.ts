// The handle of the node a hook threw for, so an error boundary's fallback can recover the node
// from the one value it is handed. Each error a hook throws for a `Failed` or a `Defect` node is
// kept beside that node's handle in a weak map, so the error stays as `getOrThrow` made it and
// the entry goes once the boundary lets the error go.
import type { Frond } from "@frondruntime/core";

/**
 * What a fallback recovers a node with: its `retry`, which starts a new attempt of a failed node,
 * its `evict`, its `read`, its `state`, and its `busy` and `landedAt`, for a fallback that shows
 * an attempt in flight. It is the node's handle itself.
 */
export type ThrownHandle = Pick<
  Frond.Handle<unknown>,
  "state" | "read" | "evict" | "retry" | "busy" | "landedAt"
>;

const thrownFor = new WeakMap<object, ThrownHandle>();

/** Throws what `throwIt` throws, kept beside `handle` when it is an object. */
export const throwFor = (handle: ThrownHandle, throwIt: () => never): never => {
  try {
    return throwIt();
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      thrownFor.set(error, handle);
    }
    throw error;
  }
};

/**
 * The handle of the node whose failure a hook threw, for an error boundary's fallback:
 * `handleOf(error)?.retry` starts a new attempt, after which the fallback resets the boundary and
 * the tree reads the node again. Answers it for what `useNode`, `useNodes`, and `Preload` throw for
 * a `Failed` or a `Defect` node, and `undefined` for anything else, such as a read the runtime's
 * stop interrupted, which no retry recovers.
 */
export const handleOf = (thrown: unknown): ThrownHandle | undefined =>
  typeof thrown === "object" && thrown !== null ? thrownFor.get(thrown) : undefined;
