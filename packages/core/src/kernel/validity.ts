// A value's validity lives with the value, in the phases that carry one, Ready and Running, so a
// phase with no value has no validity to mask and an incarnation's marks end with it. The step
// owns no clock and no policy: the runtime reads the time, decides when a time-bound value has
// aged or a hold has lapsed, and sends that as an intent carrying the time, as a settle carries
// the time it lands at. A value is marked stale (R58), ages (R59), moves when a call that is still
// the lane's settles (R60, R61), and is marked by every settle of a call that always marks (R62).
import type { Exit, Handler, Phase, Word } from "./cell";

/**
 * Whether the value is current, and from when. `Current` counts from when it landed or was
 * confirmed; `Stale` from when it went stale; `Held` is a stale value whose refresh failed at
 * `heldAt`, which starts no refresh until the hold lifts.
 */
export type Validity =
  | { readonly _tag: "Current"; readonly from: number }
  | { readonly _tag: "Stale"; readonly at: number }
  | { readonly _tag: "Held"; readonly at: number; readonly heldAt: number };

/**
 * What a value carries beside itself: its validity, and how many times this incarnation's value
 * was marked stale, which tells a refresh or a `confirm` that a mark came after it began.
 */
export interface Valuation {
  readonly validity: Validity;
  readonly marks: number;
}

type Valued = Extract<Phase, { readonly value: unknown }>;
type Running = Extract<Phase, { readonly _tag: "Running" }>;

/** The valuation of a value that lands at `at`: current, unmarked. */
export const landedAt = (at: number): Valuation => ({
  validity: { _tag: "Current", from: at },
  marks: 0,
});

const lifted = (validity: Validity): Validity =>
  validity._tag === "Held" ? { _tag: "Stale", at: validity.at } : validity;

const held = (validity: Validity, heldAt: number): Validity =>
  validity._tag === "Current" ? validity : { _tag: "Held", at: validity.at, heldAt };

/** Marked stale at `at`, unless stale already; a hold lifts, and the mark is counted. */
const marked = (valuation: Valuation, at: number): Valuation => ({
  validity:
    valuation.validity._tag === "Current" ? { _tag: "Stale", at } : lifted(valuation.validity),
  marks: valuation.marks + 1,
});

const withValuation = <P extends Valued>(phase: P, valuation: Valuation): P =>
  valuation.validity === phase.validity && valuation.marks === phase.marks
    ? phase
    : { ...phase, validity: valuation.validity, marks: valuation.marks };

/**
 * R58 Ready or Running + Invalidate → the value is stale from `at`, a hold lifts, and the mark is
 * counted. One pinned to an incarnation that ended, or met with no value, changes nothing.
 */
export const onInvalidate: Handler<"Invalidate"> = (cell, { at, incarnation }) => {
  const { phase } = cell;
  if (
    (phase._tag !== "Ready" && phase._tag !== "Running") ||
    (incarnation !== undefined && incarnation !== cell.incarnation)
  ) {
    return cell;
  }
  return { ...cell, phase: withValuation(phase, marked(phase, at)) };
};

/**
 * Running + Word from a stage the running call closed while it still runs → the word applies now,
 * with the stage's writes: `invalidate` marks the value as R58 does; `confirm` makes it current
 * from `at`, unless a mark came after the word. A word from any other job changes nothing.
 */
export const onWord: Handler<"Word"> = (cell, { job, word, at }) => {
  const { phase } = cell;
  // The same test as `live` in lane.ts, which imports this module.
  if (phase._tag !== "Running" || phase.job !== job) {
    return cell;
  }
  if (word._tag === "Invalidate") {
    return { ...cell, phase: withValuation(phase, marked(phase, at)) };
  }
  return word.marks === phase.marks
    ? {
        ...cell,
        phase: withValuation(phase, {
          validity: { _tag: "Current", from: at },
          marks: phase.marks,
        }),
      }
    : cell;
};

/**
 * R59 Ready or Running + Elapse → a current value is stale from `stale`, when given; a held one,
 * when `lift` is set, is stale again. Neither is a mark. With no value it changes nothing.
 */
export const onElapse: Handler<"Elapse"> = (cell, { stale, lift }) => {
  const { phase } = cell;
  if (phase._tag !== "Ready" && phase._tag !== "Running") {
    return cell;
  }
  let { validity } = phase;
  if (stale !== undefined && validity._tag === "Current") {
    validity = { _tag: "Stale", at: stale };
  }
  if (lift) {
    validity = lifted(validity);
  }
  return { ...cell, phase: withValuation(phase, { validity, marks: phase.marks }) };
};

/**
 * The valuation the running call leaves as it settles at `at`. `lands` says whether the call is
 * still the lane's, not superseded, with a caller on it; one that does not land leaves the
 * valuation as it was, unless R62 holds.
 *
 * R62 a call that always marks marks the value as R58 does, at `at`, whatever its end and whether
 * it lands, its body's word aside: its body wrote where the value came from, and may have reached
 * the server before it failed, timed out, was interrupted, superseded, or lost its callers.
 *
 * R60 a refresh that succeeds makes the value current from `at`, unless a mark came after its body
 * was ordered: it fetched before the mark, so the value stays stale and only a hold lifts. An
 * operation that succeeds applies its body's last word: `invalidate` marks the value as R58 does;
 * `confirm` makes it current from `at`, unless a mark came after the word.
 *
 * R61 a refresh that fails, or interrupts itself, holds a stale value from `at`. Every other end
 * leaves the valuation as it was, and an operation's word with it.
 */
export const settledValuation = (
  phase: Running,
  exit: Exit,
  word: Word | undefined,
  at: number,
  lands: boolean
): Valuation => {
  if (phase.call.invalidates) {
    return marked(phase, at);
  }
  if (!lands) {
    return phase;
  }
  const { validity, marks } = phase;
  if (phase.call.kind === "refresh") {
    if (exit._tag !== "Success") {
      return { validity: held(validity, at), marks };
    }
    return phase.ran !== marks && validity._tag !== "Current"
      ? { validity: lifted(validity), marks }
      : { validity: { _tag: "Current", from: at }, marks };
  }
  if (exit._tag !== "Success" || word === undefined) {
    return phase;
  }
  if (word._tag === "Invalidate") {
    return marked(phase, at);
  }
  return word.marks === marks ? { validity: { _tag: "Current", from: at }, marks } : phase;
};
