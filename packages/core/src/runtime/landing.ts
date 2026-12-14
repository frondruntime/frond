// A call's landing: what its settle does, in its job, before the job steps it.
//
// A body that succeeded while its call was still the lane's lands: its stage, the writes its
// `ctx.update` held back, lands in the job's one Sorus update, and a refresh's params land with it,
// and so does an operation body's last validity word, once its stage has landed. Every other end
// drops the stage and the word, so a body that failed, timed out, was interrupted or superseded,
// or ran on an incarnation that has ended leaves every box as it was, and its validity mark with
// them. A refresh that failed records its failure until the incarnation ends.
import { Exit } from "effect";
import { deserted } from "../kernel/admission";
import type { Intent } from "../kernel/cell";
import { lands } from "../kernel/lane";
import { asFault, toJobExit, workEndOf } from "./answer";
import { type HeldCall, type InstanceState, settled, stampLanding } from "./instanceState";
import { paramsOf } from "./refreshRouting";
import { dropStage, landStage } from "./stage";
import { becomeCurrent, holdValidity, landWord } from "./validity";

/**
 * The releasing call on `job` ended for the cell, at its own settle or at the close limit: what
 * its body staged, and its validity word, are dropped now, in this job, so an optimistic write is
 * taken back with the call's answer, never later, after a `stop` that has answered. A body that
 * already succeeded ends here.
 */
export const release = <A>(shared: InstanceState<A>, job: number): void => {
  const staged = shared.heldCalls?.get(job);
  if (staged === undefined) {
    return;
  }
  shared.heldCalls?.delete(job);
  if (staged.stage !== undefined) {
    dropStage(staged.stage);
  }
  if (staged.ended !== undefined) {
    shared.trace.callEnded(staged.ended.incarnation, job, staged.call, "Success");
  }
};

/** A job's intent that a call's body ended. */
type Settled = Extract<Intent, { readonly _tag: "Settled" }>;

/**
 * Lands or drops what a settled call holds, and answers the intent the job steps, `intent` or a
 * defect in its place when the call's stage throws as it lands.
 */
export const land = <A>(shared: InstanceState<A>, intent: Intent): Intent => {
  if (intent._tag !== "Settled") {
    return intent;
  }
  const staged = shared.heldCalls?.get(intent.job);
  shared.heldCalls?.delete(intent.job);
  const landed = landStaged(shared, intent, staged);
  // A body that succeeded holding a record ends here, once what it held landed or dropped.
  if (staged?.ended !== undefined) {
    shared.trace.callEnded(
      staged.ended.incarnation,
      intent.job,
      staged.call,
      workEndOf(landed.exit)
    );
  }
  return landed;
};

const landStaged = <A>(
  shared: InstanceState<A>,
  intent: Settled,
  staged: HeldCall | undefined
): Settled => {
  const { phase } = shared.cell;
  const current = lands(shared.cell, intent.job) && phase._tag === "Running";
  const refreshes = current && phase.call.kind === "refresh";
  if (!current || intent.exit._tag !== "Success") {
    if (staged?.stage !== undefined) {
      dropStage(staged.stage);
    }
    if (refreshes && intent.exit._tag === "Failure") {
      shared.lastRefresh = asFault(intent.exit.failure);
      holdValidity(shared);
    } else if (
      refreshes &&
      intent.exit._tag === "Interrupted" &&
      !phase.call.superseded &&
      !deserted(phase.call)
    ) {
      // The kernel interrupts a running refresh only when it is superseded or every caller left
      // it; one that ends interrupted with neither interrupted itself. It holds a stale value as a
      // failed refresh does, a defect holding the cause, so a watched node does not start the same
      // refresh again at once. The kernel holds the exit the body ended with as `unknown`.
      const exit = intent.exit.exit as Exit.Failure<unknown, unknown>;
      shared.lastRefresh = { _tag: "Defect", defect: exit.cause };
      holdValidity(shared);
    }
    return intent;
  }
  if (staged?.stage !== undefined) {
    // A recipe runs again as its stage lands, over the realm's values now; one that throws there
    // lands nothing, and the call ends in that defect, a refresh with its params as they were,
    // reported where the body ran, since the body's own success filed nothing.
    try {
      landStage(staged.stage);
    } catch (defect) {
      const exit = Exit.die(defect);
      const failed = toJobExit(exit);
      if (staged.ended !== undefined) {
        shared.reports.settled(failed, exit, staged.ended);
      }
      if (refreshes && failed._tag === "Failure") {
        shared.lastRefresh = asFault(failed.failure);
        holdValidity(shared);
      }
      return { ...intent, exit: failed };
    }
  }
  if (refreshes) {
    // A refresh that began before the value was marked stale fetched before the mark, so the
    // value it lands stays stale from the mark.
    const marked = phase.job <= shared.markedJob && shared.staleAt !== undefined;
    shared.params = paramsOf(phase.call);
    shared.lastRefresh = settled;
    stampLanding(shared);
    if (!marked) {
      becomeCurrent(shared, "refresh");
    }
  }
  // An operation body's last validity word lands with its call, once its stage has landed.
  if (staged?.word !== undefined) {
    landWord(shared, staged.word);
  }
  return intent;
};
