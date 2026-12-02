// What a consumer sees of a cell: the one Sorus box each instance writes once per job, after the
// step, so a watcher and an answer both read the state the step left. It is derived from the
// phase alone, so waiters, queued calls and the job count never change what a consumer sees.
import type { Phase } from "../kernel/cell";
import { asFault, type Fault, sameFaultAs } from "./answer";

/**
 * The state a consumer reads. `Idle` holds nothing and runs no attempt, `Pending` runs one,
 * `Ready` holds the committed value, and `Failed` holds the acquire's failure, or `Defect` what it
 * died of, until a retry or an evict.
 */
export type Projection<A, E = unknown> =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Pending" }
  | { readonly _tag: "Ready"; readonly value: A }
  | Fault<E>;

export const idle: Projection<never> = { _tag: "Idle" };
const pending: Projection<never> = { _tag: "Pending" };

/**
 * Projects a phase. `asValue` reads the cell's `unknown` value as the instance's own, since the
 * kernel never sees a type. `Closing` and `Disposed` project `Idle`: neither holds a value nor runs
 * an attempt of its own, and a withdrawn attempt reads `Idle` from the step that withdrew it.
 */
export const project = <A>(phase: Phase, asValue: (value: unknown) => A): Projection<A> => {
  switch (phase._tag) {
    case "Empty":
    case "Closing":
    case "Disposed":
      return idle;
    case "Acquiring":
      return pending;
    case "Ready":
    case "Running":
      return { _tag: "Ready", value: asValue(phase.value) };
    case "Failed":
      return asFault(phase.failure);
  }
};

/** Two projections a consumer cannot tell apart, so writing the second wakes no watcher. */
export const sameProjection = <A>(left: Projection<A>, right: Projection<A>): boolean => {
  switch (left._tag) {
    case "Ready":
      return right._tag === "Ready" && Object.is(left.value, right.value);
    case "Failed":
    case "Defect":
      return sameFaultAs(left, right);
    default:
      return left._tag === right._tag;
  }
};
