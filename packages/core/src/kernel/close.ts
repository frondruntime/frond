// An incarnation starts with an acquire and ends with a close or a dispose. Evict, Retry and
// Dispose are the intents that end one (R13 to R21); a close answers what waits on it and closes
// its scope as a job of its own, after the step that ended the incarnation, so the step stays
// pure while the close waits for its dependents' closes (R50). The close's end is the `Closed`
// intent, stamped with its job (R38, R39). A cascade's evict is stamped with the incarnation it
// ends, and refused once that incarnation is gone (R52). A call still running when its
// incarnation ends is releasing: its callers are answered from its own `Settled`, after its body's
// fiber has exited, or at its close's `Closed` when that close gives up at its limit (R53 to R56).
// Either way the call ends for the cell there, with a `Released` order, so nothing it held back
// outlives it: a later settle of its body finds no call to end.

import type { InterruptReason } from "../interruption/interruptReason";
import { aborted, answerCallers, answerWaiters, callers } from "./answer";
import type { Cell, Handler, Orders, Phase, Releasing, Waiting } from "./cell";
import { hasValue } from "./value";
import { noWaiters } from "./waiters";

export const acquire = (cell: Cell, waiting: Waiting, orders: Orders): Cell => {
  const job = cell.jobs + 1;
  orders.push({ _tag: "Acquire", job });
  return {
    ...cell,
    phase: { _tag: "Acquiring", job, waiters: waiting.waiters, inbox: waiting.inbox },
    incarnation: cell.incarnation + 1,
    jobs: job,
  };
};

/** P2 Empty + demand → Acquiring; no demand → Empty. */
export const toEmpty = (cell: Cell, waiting: Waiting, orders: Orders): Cell =>
  waiting.waiters.size + waiting.inbox.length > 0
    ? acquire(cell, waiting, orders)
    : { ...cell, phase: { _tag: "Empty" } };

/** A Closing phase on the close `job`, which no waiter or call waits on yet. */
export const closingPhase = (job: number): Extract<Phase, { readonly _tag: "Closing" }> => ({
  _tag: "Closing",
  job,
  waiters: noWaiters,
  inbox: [],
});

/**
 * Every waiter and queued caller on `phase` answers that it was interrupted for `reason`. A
 * running call's callers are not among them: the call is releasing, and they hear from its end.
 */
const answerWaiting = (phase: Phase, reason: InterruptReason, orders: Orders): void => {
  const answer = { _tag: "Interrupted", reason } as const;
  answerWaiters(orders, "waiters" in phase ? phase.waiters : noWaiters, answer);
  answerCallers(orders, callers("inbox" in phase ? phase.inbox : []), answer);
};

/**
 * The call `phase` leaves releasing under the close `close`: its running call, whose callers, if
 * any are left on it, are answered `reason`, unless `latest` already superseded it, which its
 * callers hear; or the call already releasing under a close in flight, kept as it was.
 */
const releasingOf = (
  phase: Phase,
  reason: InterruptReason,
  close: number
): Releasing | undefined => {
  if (phase._tag === "Closing" || phase._tag === "Disposed") {
    return phase.releasing;
  }
  if (phase._tag !== "Running") {
    return undefined;
  }
  return {
    job: phase.job,
    callers: phase.call.callers,
    reason: phase.call.superseded ? "Superseded" : reason,
    close,
  };
};

/** `phase` with `releasing` on it, or without the field when there is none. */
const holding = <P extends Phase>(phase: P, releasing: Releasing | undefined): P =>
  releasing === undefined ? phase : { ...phase, releasing };

/** The releasing call ends for the cell, and its callers answer the reason it was ended for. */
const answerReleasing = (releasing: Releasing | undefined, orders: Orders): void => {
  if (releasing !== undefined) {
    orders.push({ _tag: "Released", job: releasing.job });
    answerCallers(orders, releasing.callers, { _tag: "Interrupted", reason: releasing.reason });
  }
};

/**
 * A Failed cell's incarnation, a failed acquire's, has not ended yet: it ends when the cell leaves
 * Failed, so it ends once.
 */
const endFailed = (phase: Phase, reason: InterruptReason, orders: Orders): void => {
  if (phase._tag === "Failed") {
    orders.push({ _tag: "Ended", reason });
  }
};

/**
 * Ends the incarnation: what waits on it answers `reason`, and its scope closes. R50: a close for
 * `Withdrawn` cascades nothing, since it ends an acquire no demand holds, so no dependent waits on
 * it; a dependent linked to it is the one whose leaving withdrew it, and answers on its own.
 */
export const close = (cell: Cell, reason: InterruptReason, orders: Orders): Cell => {
  const job = cell.jobs + 1;
  const { phase } = cell;
  orders.push({ _tag: "Ended", reason });
  answerWaiting(phase, reason, orders);
  orders.push({ _tag: "Close", job });
  if (reason !== "Withdrawn") {
    orders.push({ _tag: "Cascade" });
  }
  return { ...cell, phase: holding(closingPhase(job), releasingOf(phase, reason, job)), jobs: job };
};

const dispose = (cell: Cell, orders: Orders): Cell => {
  const job = cell.jobs + 1;
  // One reason for the answers and the end, so a stop's readers and its trace say the same.
  const reason = "Stopped";
  answerWaiting(cell.phase, reason, orders);
  if (cell.phase._tag === "Acquiring" || hasValue(cell.phase)) {
    orders.push({ _tag: "Ended", reason }, { _tag: "Close", job });
  }
  endFailed(cell.phase, reason, orders);
  return {
    ...cell,
    phase: holding({ _tag: "Disposed" }, releasingOf(cell.phase, reason, job)),
    jobs: job,
  };
};

export const onEvict: Handler<"Evict"> = (cell, intent, orders) => {
  if (intent.incarnation !== undefined && intent.incarnation !== cell.incarnation) {
    return cell; // R52 a stamped evict of an ended incarnation
  }
  const { phase } = cell;
  switch (phase._tag) {
    case "Acquiring":
    case "Ready":
    case "Running":
      return close(cell, intent.reason, orders); // R13 → Closing
    case "Failed":
      endFailed(phase, intent.reason, orders);
      orders.push({ _tag: "Cascade" }); // R14, R14c
      if (phase.closing !== undefined) {
        // R14c Failed{closing} + Evict → Closing: the close in flight is kept
        return { ...cell, phase: closingPhase(phase.closing) };
      }
      return toEmpty(cell, { waiters: noWaiters, inbox: [] }, orders); // R14 Failed + Evict → Empty
    case "Empty":
      orders.push({ _tag: "Cascade" });
      return cell; // R15
    default:
      // R16 Closing or Disposed + Evict: nothing; a dependent that links during a close waits
      // for the next incarnation
      return cell;
  }
};

export const onRetry: Handler<"Retry"> = (cell, _intent, orders) => {
  const { phase } = cell;
  // A Retry ends the Failed incarnation, so it takes that incarnation's dependents
  if (phase._tag !== "Failed") {
    return cell; // R18 any other state: nothing
  }
  endFailed(phase, "Evicted", orders);
  orders.push({ _tag: "Cascade" }); // R17, R18c
  if (phase.closing !== undefined) {
    // R18c Failed{closing} + Retry → Closing, as R14c: the failed attempt's
    // close keeps running, and the next demand acquires once it settles
    return { ...cell, phase: closingPhase(phase.closing) };
  }
  // R17 Failed + Retry → Acquiring: the Cascade went out before the Acquire
  return acquire(cell, { waiters: noWaiters, inbox: [] }, orders);
};

export const onDispose: Handler<"Dispose"> = (cell, _intent, orders) => {
  const { phase } = cell;
  if (phase._tag === "Disposed") {
    return cell; // R19
  }
  // R20 Closing, R20f Failed{closing}, R21 any other state → Disposed. A close already in flight
  // keeps running: the runtime waits for every close it started, and the stamp refuses its
  // `Closed` (R38)
  return dispose(cell, orders);
};

export const onClosed: Handler<"Closed"> = (cell, { job }, orders) => {
  const { phase } = cell;
  if (phase._tag === "Closing" && phase.job === job) {
    // R39 Closing + its close ended → Empty; demand acquires again through P2. R55: a call still
    // releasing means the close gave up at its limit, so its callers answer now, as the close
    // goes on in the background
    answerReleasing(phase.releasing, orders);
    return toEmpty(cell, phase, orders);
  }
  if (phase._tag === "Disposed" && phase.releasing?.close === job) {
    // R56 Disposed + the close a releasing call waits under ended at its limit → its callers
    // answer now
    answerReleasing(phase.releasing, orders);
    return { ...cell, phase: { _tag: "Disposed" } };
  }
  if (phase._tag === "Failed" && phase.closing === job) {
    // R39f Failed{closing} + its close ended → Failed. It holds no waiter or call: close took
    // them, and R6f and R11 answer the rest
    return { ...cell, phase: { _tag: "Failed", failure: phase.failure } };
  }
  // R38 a close that is not the one in flight, such as one still running when the cell was
  // disposed: refused by the stamp
  return cell;
};

/**
 * R53 Closing or Disposed + the releasing call's own `Settled` → its callers answer the reason it
 * was ended for, whatever its exit, now that its body's fiber has exited and its finalizers ran.
 * Answers whether the settle was that call's.
 */
export const settleReleasing = (cell: Cell, job: number, orders: Orders): Cell | undefined => {
  const { phase } = cell;
  if ((phase._tag !== "Closing" && phase._tag !== "Disposed") || phase.releasing?.job !== job) {
    return undefined;
  }
  answerReleasing(phase.releasing, orders);
  const { releasing: _released, ...rest } = phase;
  return { ...cell, phase: rest };
};

/**
 * R54 a caller of a releasing call leaves: it is answered at once and leaves the call, whose body
 * is already being interrupted. Answers whether the caller was one.
 */
export const leaveReleasing = (cell: Cell, caller: number, orders: Orders): Cell | undefined => {
  const { phase } = cell;
  if (
    (phase._tag !== "Closing" && phase._tag !== "Disposed") ||
    phase.releasing?.callers.includes(caller) !== true
  ) {
    return undefined;
  }
  answerCallers(orders, [caller], aborted);
  const callers = phase.releasing.callers.filter((other) => other !== caller);
  return { ...cell, phase: { ...phase, releasing: { ...phase.releasing, callers } } };
};
