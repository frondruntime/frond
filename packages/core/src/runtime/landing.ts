// A call's landing: what its settle does, in its job, before the job steps it.
//
// A body that succeeded while its call was still the lane's lands: its stage, the writes its
// `ctx.update` held back, lands in the job's one Sorus update, and a refresh's params land with it.
// Every other end drops the stage, so a body that failed, timed out, was interrupted or superseded,
// or ran on an incarnation that has ended leaves every box as it was. A refresh that failed records
// its failure until the incarnation ends.
import { Exit } from "effect";
import type { Intent } from "../kernel/cell";
import { refreshName } from "../node";
import { asFault, toJobExit, workEndOf } from "./answer";
import {
  type InstanceState,
  mayCommit,
  type StagedCall,
  settled,
  stampLanding,
} from "./instanceState";
import { paramsOf } from "./refreshRouting";
import { dropStage, landStage } from "./stage";
import { becomeCurrent, holdValidity } from "./validity";

/** A job's intent that a call's body ended. */
type Settled = Extract<Intent, { readonly _tag: "Settled" }>;

/**
 * Lands or drops what a settled call holds, and answers the intent the job steps: `intent`, or a
 * defect in its place when the call's stage throws as it lands.
 */
export const land = <A>(shared: InstanceState<A>, intent: Intent): Intent => {
  if (intent._tag !== "Settled") {
    return intent;
  }
  const staged = shared.callStages?.get(intent.job);
  shared.callStages?.delete(intent.job);
  const landed = landStaged(shared, intent, staged);
  // A body that succeeded with a stage ends here, as its stage landed or not.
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
  staged: StagedCall | undefined
): Settled => {
  const { phase } = shared.cell;
  const current = mayCommit(shared, intent.job) && phase._tag === "Running";
  const refreshes = current && phase.call.name === refreshName;
  if (!current || intent.exit._tag !== "Success") {
    if (staged !== undefined) {
      dropStage(staged.stage);
    }
    if (refreshes && intent.exit._tag === "Failure") {
      shared.lastRefresh = asFault(intent.exit.failure);
      holdValidity(shared);
    }
    return intent;
  }
  if (staged !== undefined) {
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
  return intent;
};
