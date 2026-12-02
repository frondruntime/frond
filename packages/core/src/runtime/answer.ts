// How exits cross the interpreter's boundary in both directions: an acquire's or a body's Effect
// exit as the kernel reads it, and a kernel answer as the Effect its reader or caller resumes with.
// An answer is delivered as a later job, and the job hands the resume back as an output, which runs
// in the job's task once the job has returned, so a reader's or caller's continuation never runs on
// the job's stack and nothing posted meanwhile runs first.
import { Cause, Effect, Exit } from "effect";
import type { WorkEnd } from "../event";
import type { InterruptReason } from "../interruption/interruptReason";
import type { CallerAnswer, Exit as JobExit, WaiterAnswer } from "../kernel/cell";
import type { Output } from "../kernel/scheduler";
import { hasValue } from "../kernel/value";
import type { NodeBase } from "../nodeBase";
import { fileAlso } from "../report";
import type { Instance } from "./instance";
import type { InstanceState } from "./instanceState";
import type { InstanceReports } from "./reports";

/**
 * How an acquire or a body ended in error: `Failed` with a failure it declared, or `Defect` with
 * what it died of. The kernel stores this as the failure it holds, so the two stay apart.
 */
export type Fault<E = unknown> =
  | { readonly _tag: "Failed"; readonly failure: E }
  | { readonly _tag: "Defect"; readonly defect: unknown };

/**
 * Why a read or a call ended without a value: the acquire or the body failed or died, or the read
 * or call was interrupted.
 */
export type ReadError<E = unknown> =
  | Fault<E>
  | { readonly _tag: "Interrupted"; readonly reason: InterruptReason };

/**
 * The defects the runtime answers with. A body that fails with one forwarded a call or read that
 * died, so it ends in that defect, not in a failure it declared: an app that switches on a
 * forwarded outcome takes the same branch as on the direct one. Only these are kept as they are; an
 * app's own error is classified by where it was raised, never by its tag.
 */
const answeredDefects = new WeakSet<object>();

/** A defect fault the runtime answers with, which a body that forwards it ends in. */
export const defectOf = (defect: unknown): Fault => {
  const fault: Fault = { _tag: "Defect", defect };
  answeredDefects.add(fault);
  return fault;
};

/** The fault a cause holds that is not an interruption alone: a failure wins over a defect. */
const faultOf = (cause: Cause.Cause<unknown>): Fault => {
  const failure = Cause.findErrorOption(cause);
  if (failure._tag === "None") {
    return defectOf(Cause.squash(cause));
  }
  const { value } = failure;
  return typeof value === "object" && value !== null && answeredDefects.has(value)
    ? (value as Fault)
    : { _tag: "Failed", failure: value };
};

/** A failure the kernel holds, read back as the fault `toJobExit` stored it as. */
export const asFault = (failure: unknown): Fault => failure as Fault;

/** Two faults a consumer cannot tell apart: the same tag and the same failure or defect. */
const sameFault = (left: Fault, right: Fault): boolean =>
  left._tag === "Failed"
    ? right._tag === "Failed" && Object.is(left.failure, right.failure)
    : right._tag === "Defect" && Object.is(left.defect, right.defect);

/** A state of a kind that holds faults is one: `Failed` or `Defect`. */
const isFault = <S extends { readonly _tag: string }>(state: S): state is Extract<S, Fault> =>
  state._tag === "Failed" || state._tag === "Defect";

/** A fault, and a state of a kind that holds faults, a consumer cannot tell apart. */
export const sameFaultAs = <S extends { readonly _tag: string }>(left: Fault, right: S): boolean =>
  isFault(right) && sameFault(left, right);

/**
 * A read's value and the incarnation that held it, and, for a read that went on from a destroyed
 * instance to its key's next one, the instance that answered it.
 */
export interface Linked<A> {
  readonly value: A;
  readonly incarnation: number;
  readonly at?: Instance<unknown>;
}

/**
 * A failed exit made anew from `exit`'s cause, so it names one occurrence even when the Effect that
 * ended passed on an exit shared with other runs; a success is kept as it is.
 */
export const occurrenceOf = <A, E>(exit: Exit.Exit<A, E>): Exit.Exit<A, E> =>
  Exit.isFailure(exit) ? Exit.failCause(exit.cause) : exit;

/**
 * An Effect exit as the kernel reads it: an interruption alone is `Interrupted`, not a failure, and
 * any other cause is stored as its fault.
 */
export const toJobExit = (exit: Exit.Exit<unknown, unknown>): JobExit => {
  if (Exit.isSuccess(exit)) {
    return { _tag: "Success", value: exit.value, exit };
  }
  return Cause.hasInterruptsOnly(exit.cause)
    ? { _tag: "Interrupted", exit }
    : { _tag: "Failure", failure: faultOf(exit.cause), exit };
};

/**
 * How the work that ended with `exit` ended, as its event tells it: a fault keeps its tag, so a
 * declared failure ends as `Failure` and a defect as `Defect`.
 */
export const workEndOf = (exit: JobExit): WorkEnd =>
  exit._tag === "Failure"
    ? asFault(exit.failure)._tag === "Failed"
      ? "Failure"
      : "Defect"
    : exit._tag;

// The kernel hands a call's exit back as the Effect exit the body ended with. An interruption
// alone reaches a caller only when the body interrupted itself, which is answered as a defect
// holding the cause: one the kernel ordered ends a call no caller is left on, or one superseded,
// whose callers are told so.
const callOutcome = (
  reports: InstanceReports,
  answer: CallerAnswer
): Effect.Effect<unknown, ReadError> => {
  switch (answer._tag) {
    case "Exit": {
      const exit = answer.exit as Exit.Exit<unknown, unknown>;
      if (Exit.isSuccess(exit)) {
        return Effect.succeed(exit.value);
      }
      if (Cause.hasInterruptsOnly(exit.cause)) {
        // Its report is built when the first caller is answered with it, and each fault after.
        reports.interrupted(exit);
        const defect: ReadError = defectOf(exit.cause);
        fileAlso(defect, exit);
        return Effect.fail(defect);
      }
      // Each caller gets a fault of its own, filed under the report of the body's occurrence, which
      // was filed under this exit, made for that occurrence alone.
      const fault = faultOf(exit.cause);
      fileAlso(fault, exit);
      return Effect.fail(fault);
    }
    case "Failure":
      return Effect.fail(asFault(answer.failure));
    case "Interrupted":
      return Effect.fail({ _tag: "Interrupted", reason: answer.reason });
    case "Rejected":
      return Effect.fail({ _tag: "Interrupted", reason: "Rejected" });
  }
};

// A `Read` reads the cell when its job runs, so a reader is never answered with a value its
// incarnation no longer held when the job ran.
const outcome = <A>(
  shared: InstanceState<A>,
  answer: WaiterAnswer
): Effect.Effect<Linked<NodeBase<A>>, ReadError> => {
  switch (answer._tag) {
    case "Read": {
      const { cell } = shared;
      const { phase } = cell;
      if (cell.incarnation === answer.incarnation && hasValue(phase)) {
        return Effect.succeed({
          value: shared.asValue(phase.value),
          incarnation: cell.incarnation,
        });
      }
      if (phase._tag === "Failed") {
        return Effect.fail(asFault(phase.failure));
      }
      return Effect.fail({
        _tag: "Interrupted",
        reason: phase._tag === "Disposed" ? "Stopped" : "Evicted",
      });
    }
    case "Failure":
      return Effect.fail(asFault(answer.failure));
    case "Interrupted":
      return Effect.fail({ _tag: "Interrupted", reason: answer.reason });
  }
};

// Takes the resume of `to` out of `resumes` and hands it back as the job's output, with the answer
// worked out now, after the delete; no output when `to` was interrupted and has already left.
const resumeOutput = <A, R>(
  resumes: Map<number, R> | undefined,
  resumeOf: (entry: R) => (answer: Effect.Effect<A, ReadError>) => void,
  to: number,
  answerOf: () => Effect.Effect<A, ReadError>
): ReadonlyArray<Output> => {
  const entry = resumes?.get(to);
  if (entry === undefined) {
    return [];
  }
  resumes?.delete(to);
  const resume = resumeOf(entry);
  const answered = answerOf();
  return [() => resume(answered)];
};

/** Answers the reader `to` in its answer job, handing its resume back as the job's output. */
export const deliver = <A>(
  shared: InstanceState<A>,
  to: number,
  answer: WaiterAnswer
): ReadonlyArray<Output> =>
  resumeOutput(
    shared.waiting,
    (resume) => resume,
    to,
    () => outcome(shared, answer)
  );

/** Answers the caller `to` as a reader is answered: as a later job, resumed as its output. */
export const deliverCall = <A>(
  shared: InstanceState<A>,
  to: number,
  answer: CallerAnswer
): ReadonlyArray<Output> =>
  resumeOutput(
    shared.calling,
    (caller) => caller.resume,
    to,
    () => callOutcome(shared.reports, answer)
  );
