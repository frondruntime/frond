// How exits cross the interpreter's boundary in both directions: an acquire's or a body's Effect
// exit as the kernel reads it, and a kernel answer as the Effect its reader or caller resumes with.
// An answer is delivered as a later job, and the job hands the resume back as an output, which runs
// in the job's task once the job has returned, so a reader's or caller's continuation never runs on
// the job's stack and nothing posted meanwhile runs first.
import { Cause, Effect, Exit } from "effect";
import type { WorkEnd } from "../event";
import type { InterruptReason } from "../interruption/interruptReason";
import type { CallerAnswer, Exit as JobExit, Order, WaiterAnswer } from "../kernel/cell";
import type { Output } from "../kernel/scheduler";
import { hasValue } from "../kernel/value";
import type { NodeBase } from "../nodeBase";
import { fileAlso } from "../report";
import { type InstanceState, reportDefect } from "./instanceState";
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

/**
 * How a cause that is not an interruption alone ended: the one fault its answer holds, the first
 * failure winning over the first defect, and every other defect in it, which no answer holds, such
 * as that of a finalizer that died after the body failed.
 */
const classify = (
  cause: Cause.Cause<unknown>
): { readonly fault: Fault; readonly beside: ReadonlyArray<unknown> } => {
  const defects = cause.reasons.filter(Cause.isDieReason).map((reason) => reason.defect);
  const failure = cause.reasons.find(Cause.isFailReason);
  if (failure === undefined) {
    // With no failure the squash is the first defect, so the rest are beside it.
    return { fault: defectOf(Cause.squash(cause)), beside: defects.slice(1) };
  }
  const value = failure.error;
  return {
    fault:
      typeof value === "object" && value !== null && answeredDefects.has(value)
        ? (value as Fault)
        : { _tag: "Failed", failure: value },
    beside: defects,
  };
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

/** A read's value and the incarnation that held it. */
export interface Linked<A> {
  readonly value: A;
  readonly incarnation: number;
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
    : { _tag: "Failure", failure: classify(exit.cause).fault, exit };
};

/**
 * The defects of a body's exit that may reach nobody: `answer`, the defect its answer holds, which
 * nobody hears when its callers are not answered with it or have all left; and `beside`, every
 * other defect in its cause, which no answer holds. Read where its call settles and where its
 * answer is delivered, so both log from one reading.
 */
export const defectsOf = (
  exit: JobExit
): { readonly answer: ReadonlyArray<unknown>; readonly beside: ReadonlyArray<unknown> } => {
  if (exit._tag !== "Failure") {
    return { answer: [], beside: [] };
  }
  const fault = asFault(exit.failure);
  const { cause } = exit.exit as Exit.Failure<unknown, unknown>;
  return {
    answer: fault._tag === "Defect" ? [fault.defect] : [],
    beside: classify(cause).beside,
  };
};

/**
 * Whether a step's `orders` answer someone with what `exit` ended in: callers with the exit itself,
 * or readers or callers with its failure. A reader or caller may leave before its answer is
 * delivered, so the delivery tells whether one heard it: callers' delivery logs the defect it
 * reaches none of, and the answer by failure is logged behind its deliveries when none heard it.
 */
export const answeredIn = (exit: JobExit, orders: ReadonlyArray<Order>): boolean =>
  orders.some((order) => {
    if (order._tag === "AnswerCallers" && order.answer._tag === "Exit") {
      return order.answer.exit === exit.exit;
    }
    return failureAnswer(exit, order) !== undefined;
  });

// The answer by failure `order` gives with the fault `exit` ended in, if it gives one.
const failureAnswer = (exit: JobExit, order: Order): WaiterAnswer | undefined =>
  (order._tag === "AnswerWaiter" || order._tag === "AnswerCallers") &&
  order.answer._tag === "Failure" &&
  exit._tag === "Failure" &&
  order.answer.failure === exit.failure
    ? order.answer
    : undefined;

/**
 * Logs the defect `exit` ended in behind the answers a settle's `orders` give with it by failure,
 * when none of them is heard. Only an acquire's settle gives such an answer: one answer, shared by
 * every reader and queued caller it reaches, each answered in a job of its own, so any of them may
 * leave before its answer. The answer is held as the one the instance owes a log for, a delivery
 * that reaches a resume lets it go, and a job posted behind every delivery logs it if none did.
 */
export const logUnlessHeard = <A>(
  shared: InstanceState<A>,
  exit: JobExit,
  orders: ReadonlyArray<Order>,
  incarnation: number
): void => {
  if (exit._tag !== "Failure") {
    return;
  }
  const fault = asFault(exit.failure);
  const owed = orders
    .map((order) => failureAnswer(exit, order))
    .find((answer) => answer !== undefined);
  if (fault._tag !== "Defect" || owed === undefined) {
    return;
  }
  shared.unheard = owed;
  shared.scheduler.post("Unheard", () => {
    if (shared.unheard === owed) {
      shared.unheard = undefined;
      reportDefect(shared, fault.defect, incarnation);
    }
    return [];
  });
};

// A delivered answer that reached a resume was heard, so the defect it holds is owed no log.
const heard = <A>(shared: InstanceState<A>, answer: WaiterAnswer | CallerAnswer): void => {
  if (shared.unheard === answer) {
    shared.unheard = undefined;
  }
};

/**
 * The defects of work that ended with `exit` that only a log tells of: every defect in it when no
 * answer holds it, and those beside its answer's fault when one does. Every end of work is read
 * here, a call's, a refresh's, an acquire's, a close's and a live run's, so no defect is lost
 * for want of a caller and none is told twice.
 */
export const unheard = (exit: JobExit, answered: boolean): ReadonlyArray<unknown> => {
  const { answer, beside } = defectsOf(exit);
  return answered ? beside : [...answer, ...beside];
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
        // Its report is built once, by the first caller answered with it or, for a refresh, where
        // the refresh lands, and each fault after is filed under it.
        reports.interrupted(exit);
        const defect: ReadError = defectOf(exit.cause);
        fileAlso(defect, exit);
        return Effect.fail(defect);
      }
      // Each caller gets a fault of its own, filed under the report of the body's occurrence, which
      // was filed under this exit, made for that occurrence alone.
      const { fault } = classify(exit.cause);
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

/**
 * Answers the reader `to` in its answer job, handing its resume back as the job's output. A reader
 * that left since the step has no resume; one that has a resume hears the defect its answer holds.
 */
export const deliver = <A>(
  shared: InstanceState<A>,
  to: number,
  answer: WaiterAnswer
): ReadonlyArray<Output> => {
  const outputs = resumeOutput(
    shared.waiting,
    (resume) => resume,
    to,
    () => outcome(shared, answer)
  );
  if (outputs.length > 0) {
    heard(shared, answer);
  }
  return outputs;
};

/**
 * Answers the callers `to` in one job, as a reader is answered. A caller that left since the step
 * has no resume; a body's defect that reaches none of them is logged, or nothing would tell of it.
 * Callers with a resume hear the acquire's defect their answer holds.
 */
export const deliverCalls = <A>(
  shared: InstanceState<A>,
  to: ReadonlyArray<number>,
  answer: CallerAnswer
): ReadonlyArray<Output> => {
  const outputs = to.flatMap((id) =>
    resumeOutput(
      shared.calling,
      (caller) => caller.resume,
      id,
      () => callOutcome(shared.reports, answer)
    )
  );
  if (outputs.length > 0) {
    heard(shared, answer);
  } else if (answer._tag === "Exit") {
    const exit = toJobExit(answer.exit as Exit.Exit<unknown, unknown>);
    for (const defect of defectsOf(exit).answer) {
      reportDefect(shared, defect, shared.cell.incarnation);
    }
  }
  return outputs;
};
