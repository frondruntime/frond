// A call's landing: what its settle does, in its job, before the job steps it.
//
// A body that succeeded while its call was still the lane's lands: its stage, the writes its
// `ctx.update` held back, lands in the job's one Sorus update, and a refresh's params land with it,
// and so does an operation body's last validity word, once its stage has landed. Every other end
// drops the stage and the word, so a body that failed, timed out, was interrupted or superseded,
// or ran on an incarnation that has ended leaves every box as it was, and its validity mark with
// them. A refresh that failed records its failure until the incarnation ends.
import { Exit } from "effect";
import type { WorkEnd } from "../event";
import type { Intent } from "../kernel/cell";
import { lands } from "../kernel/lane";
import { fileAlso } from "../report";
import { asFault, type Fault, toJobExit, workEndOf } from "./answer";
import {
  type CallRecord,
  callAt,
  type InstanceState,
  settled,
  stampLanding,
} from "./instanceState";
import { paramsOf } from "./refreshRouting";
import { dropStage, landStage } from "./stage";
import { becomeCurrent, failRefresh, landWord, liftHold } from "./validity";

// Ends the call on `job` that `record` holds, once what it staged has landed or dropped: its
// record goes, and its end event is emitted. Every call ends here, once, whatever ended it.
const endCall = <A>(
  shared: InstanceState<A>,
  job: number,
  record: CallRecord,
  end: WorkEnd
): void => {
  shared.calls?.delete(job);
  shared.trace.callEnded(record.incarnation, job, record.call, end);
};

/**
 * The releasing call on `job` ended for the cell, at its own settle or at the close limit. One
 * whose settle has not run yet ends here: its stage and its validity word are dropped now, in this
 * job, so an optimistic write is taken back with the call's answer, never later, after a `stop`
 * that has answered. Its end is the one its body ended with, or `Interrupted` for a body that still
 * runs, which its close gave up on.
 */
export const release = <A>(shared: InstanceState<A>, job: number): void => {
  const record = shared.calls?.get(job);
  if (record === undefined) {
    return;
  }
  if (record.stage !== undefined) {
    dropStage(record.stage);
  }
  const exit = record.fiber.pollUnsafe();
  endCall(shared, job, record, exit === undefined ? "Interrupted" : workEndOf(toJobExit(exit)));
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
  const record = shared.calls?.get(intent.job);
  if (record === undefined) {
    return intent;
  }
  const landed = landStaged(shared, intent, record);
  // The call ends here, once what it held landed or dropped.
  endCall(shared, intent.job, record, workEndOf(landed.exit));
  return landed;
};

const landStaged = <A>(shared: InstanceState<A>, intent: Settled, record: CallRecord): Settled => {
  const { phase } = shared.cell;
  const current = lands(shared.cell, intent.job, intent.left) && phase._tag === "Running";
  const refreshes = current && phase.call.kind === "refresh";
  if (!current || intent.exit._tag !== "Success") {
    if (record.stage !== undefined) {
      dropStage(record.stage);
    }
    if (refreshes && intent.exit._tag === "Failure") {
      failRefresh(shared, asFault(intent.exit.failure));
    } else if (refreshes && intent.exit._tag === "Interrupted" && !phase.call.superseded) {
      // The kernel interrupts a running refresh only when it is superseded, since no caller owns
      // it; one that ends interrupted and was not superseded interrupted itself. It holds a stale
      // value as a failed refresh does, a defect holding the cause, so a watched node does not
      // start the same refresh again at once. It has a defect's report, built here once, whether
      // or not a caller is answered with it, and its refresh state finds that report. The kernel
      // holds the exit the body ended with as `unknown`.
      const exit = intent.exit.exit as Exit.Failure<unknown, unknown>;
      const fault: Fault = { _tag: "Defect", defect: exit.cause };
      shared.reports.interrupted(exit);
      fileAlso(fault, exit);
      failRefresh(shared, fault);
    }
    return intent;
  }
  if (record.stage !== undefined) {
    // A recipe runs again as its stage lands, over the realm's values now; one that throws there
    // lands nothing, and the call ends in that defect, a refresh with its params as they were,
    // reported where the body ran, since the body's own success filed nothing.
    try {
      landStage(record.stage);
    } catch (defect) {
      const exit = Exit.die(defect);
      const failed = toJobExit(exit);
      shared.reports.settled(failed, exit, callAt(record, intent.job));
      if (refreshes && failed._tag === "Failure") {
        failRefresh(shared, asFault(failed.failure));
      }
      return { ...intent, exit: failed };
    }
  }
  if (refreshes) {
    // A refresh whose body was ordered before the value was marked stale fetched before the mark,
    // so the value it lands stays stale from the mark.
    const marked = record.marks !== shared.staleMarks && shared.validity._tag !== "Current";
    shared.params = paramsOf(phase.call);
    shared.lastRefresh = settled;
    const now = stampLanding(shared);
    if (marked) {
      liftHold(shared);
    } else {
      becomeCurrent(shared, "refresh", now);
    }
  }
  // An operation body's last validity word lands with its call, once its stage has landed.
  if (record.word !== undefined) {
    landWord(shared, record.word);
  }
  return intent;
};
