// The lane is the Running phase: one call runs at a time, and the next leaves the inbox only once
// the cell is Ready again, so the calls of one node never interleave. A call is admitted by the four
// insert rules (R10 to R12), its callers leave it (R46 to R49), and an acquire's settle commits its
// result while a call's settle releases the lane, each refusing a stale stamp (R30 to R36, R40).
// A dependent's call is pinned to the incarnation it saw, and reaches no other (R51). A call whose
// caller left before it arrived only ever joins the running call of its incarnation (R57).
import { admit, deserted, superseded } from "./admission";
import { answerCallers, answerWaiters, callers } from "./answer";
import type { Call, Cell, Exit, Handler, Mint, Orders, Phase, WaiterAnswer } from "./cell";
import { closingPhase, settleReleasing, toEmpty } from "./close";
import { hasValue } from "./value";
import { hasWaiter, idsOf, noWaiters, withoutWaiter } from "./waiters";

/** P1 Ready + a queued call → Running; no queued call → Ready. */
const toReady = (
  cell: Cell,
  value: unknown,
  inbox: ReadonlyArray<Call>,
  orders: Orders,
  mint: Mint
): Cell => {
  const [call, ...rest] = inbox;
  if (call !== undefined) {
    const job = mint();
    orders.push({ _tag: "Run", job, call });
    return { ...cell, phase: { _tag: "Running", value, job, call, inbox: rest } };
  }
  return { ...cell, phase: { _tag: "Ready", value } };
};

export const onCall: Handler<"Call"> = (cell, intent, orders, mint) => {
  const { phase } = cell;
  const ended =
    intent.incarnation !== undefined &&
    (intent.incarnation !== cell.incarnation || !hasValue(phase));
  if (intent.left === true) {
    // R57 a left call pinned to an incarnation that ended reaches no other, even to join
    return ended ? cell : joinedByLeft(cell, intent.call);
  }
  if (phase._tag === "Disposed") {
    answerCallers(orders, [intent.call.id], { _tag: "Interrupted", reason: "Stopped" }); // R10
    return cell;
  }
  if (ended) {
    // R51 a pinned call whose incarnation ended answers at once and never queues for the next
    answerCallers(orders, [intent.call.id], { _tag: "Interrupted", reason: "Evicted" });
    return cell;
  }
  if (phase._tag === "Failed") {
    // R11 Failed + Call answers the failure, decided here, its close running or not
    answerCallers(orders, [intent.call.id], { _tag: "Failure", failure: phase.failure });
    return cell;
  }
  // R12 the four insert rules; `latest` interrupts the running call of its name
  const admitted = admit(
    phase._tag === "Running" ? phase.call : undefined,
    "inbox" in phase ? phase.inbox : [],
    intent.call
  );
  for (const [to, reply] of admitted.answers) {
    answerCallers(orders, [to], reply);
  }
  if (phase._tag === "Running" && admitted.running !== undefined) {
    if (admitted.interrupt) {
      orders.push({ _tag: "Interrupt", job: phase.job });
    }
    return { ...cell, phase: { ...phase, call: admitted.running, inbox: admitted.inbox } };
  }
  switch (phase._tag) {
    case "Empty":
      return toEmpty(cell, { waiters: noWaiters, inbox: admitted.inbox }, orders, mint);
    case "Ready":
      return toReady(cell, phase.value, admitted.inbox, orders, mint);
    default:
      return { ...cell, phase: { ...phase, inbox: admitted.inbox } };
  }
};

/**
 * R57 a call whose caller left before it arrived joins the running call when the insert rules would
 * only join it, so that call hears its callers arrive and leave in the order they did: dropped, the
 * caller's own leave would find it gone, and callers who change over with one always waiting could
 * leave it with none. Anywhere else the call would start, queue, supersede or answer something
 * for no one, so it changes nothing; its caller's `Abort`, which follows, finds no call (R47).
 */
const joinedByLeft = (cell: Cell, call: Call): Cell => {
  const { phase } = cell;
  if (phase._tag !== "Running") {
    return cell;
  }
  const admitted = admit(phase.call, phase.inbox, call);
  const joins =
    admitted.running !== undefined &&
    admitted.running !== phase.call &&
    admitted.inbox === phase.inbox &&
    admitted.answers.length === 0 &&
    !admitted.interrupt;
  return joins ? { ...cell, phase: { ...phase, call: admitted.running } } : cell;
};

/** `call` without its caller `id`. */
const without = (call: Call, id: number): Call => ({
  ...call,
  callers: withoutWaiter(call.callers, id),
});

/**
 * A caller leaves its call, placer or joiner, running or queued. The call ends only when its last
 * owner has left, so one caller's abort never cancels work another still waits on.
 */
export const onAbort: Handler<"Abort"> = (cell, { caller: id }, orders) => {
  const { phase } = cell;
  if (phase._tag === "Running" && hasWaiter(phase.call.callers, id)) {
    const call = without(phase.call, id);
    if (deserted(call) && !call.superseded) {
      // R46 Running + its last caller aborts → its job is interrupted; R36 settles it
      orders.push({ _tag: "Interrupt", job: phase.job });
    }
    return { ...cell, phase: { ...phase, call } };
  }
  if (!("inbox" in phase)) {
    return cell; // R47 a phase with no queued call
  }
  // R48 a caller leaves a queued call another still waits on: the call stays; R49 the last one
  // leaves: it goes, and an acquire under way goes on; R47 a caller on none: nothing
  const inbox = phase.inbox
    .map((call) => (hasWaiter(call.callers, id) ? without(call, id) : call))
    .filter((call) => !deserted(call));
  return { ...cell, phase: { ...phase, inbox } };
};

/** The lane released with the value the call found; P1 takes the next queued call. */
const released = (
  cell: Cell,
  phase: Extract<Phase, { readonly _tag: "Running" }>,
  orders: Orders,
  mint: Mint
): Cell => toReady(cell, phase.value, phase.inbox, orders, mint);

/** R31 to R33: an attempt's own settle. */
const acquired = (
  cell: Cell,
  phase: Extract<Phase, { readonly _tag: "Acquiring" }>,
  exit: Exit,
  orders: Orders,
  mint: Mint
): Cell => {
  switch (exit._tag) {
    case "Success": {
      // R31 Acquiring + Success → Ready, the waiters read it; P1 runs a queued call
      const read: WaiterAnswer = { _tag: "Read", incarnation: cell.incarnation };
      answerWaiters(orders, phase.waiters, read);
      orders.push({ _tag: "Committed" });
      return toReady(cell, exit.value, phase.inbox, orders, mint);
    }
    case "Failure": {
      // R32 Acquiring + Failure → Failed{closing}: the waiters and calls answer the failure now,
      // decided here so a Retry or Evict before they resume cannot change it, and the attempt's
      // scope closes after, as the cell's own close
      const failure = { _tag: "Failure", failure: exit.failure } as const;
      answerWaiters(orders, phase.waiters, failure);
      answerCallers(orders, callers(phase.inbox), failure);
      const closing = mint();
      orders.push({ _tag: "Close", job: closing });
      return { ...cell, phase: { _tag: "Failed", failure: exit.failure, closing } };
    }
    case "Interrupted": {
      // R33 Acquiring + interrupted by its own body → Closing: the waiters and calls
      // answer now, and the attempt's scope closes as the cell's own close, so the next acquire
      // waits for it as R4 makes every demand during a close wait
      const interrupted = { _tag: "Interrupted", reason: "AcquireInterrupted" } as const;
      answerWaiters(orders, phase.waiters, interrupted);
      answerCallers(orders, callers(phase.inbox), interrupted);
      const job = mint();
      orders.push({ _tag: "Ended", reason: interrupted.reason }, { _tag: "Close", job });
      return { ...cell, phase: closingPhase(job) };
    }
  }
};

export const onSettled: Handler<"Settled"> = (cell, { job, exit }, orders, mint) => {
  const { phase } = cell;
  switch (phase._tag) {
    case "Acquiring": {
      if (phase.job !== job) {
        return cell; // R30 Acquiring + stale Settled: refused by the stamp
      }
      return acquired(cell, phase, exit, orders, mint);
    }
    case "Running": {
      if (phase.job !== job) {
        return cell; // R34 Running + stale Settled: refused by the stamp
      }
      const ids = idsOf(phase.call.callers);
      if (phase.call.superseded) {
        // R35 Running + superseded by `latest` → Ready unchanged, whatever its exit; it answers Superseded
        answerCallers(orders, ids, superseded);
        return released(cell, phase, orders, mint);
      }
      // R36 Running + any settle → Ready with the value it had: a call never replaces the result
      answerCallers(orders, ids, { _tag: "Exit", exit: exit.exit });
      return released(cell, phase, orders, mint);
    }
    default:
      // R53 a releasing call's own settle answers its callers; R40 any other settle in Closing,
      // Failed, Empty, Ready or Disposed is a late settle of an ended incarnation's job
      return settleReleasing(cell, job, orders) ?? cell;
  }
};

/**
 * Whether the settle of `job` lands what its body did, its staged writes and, for a refresh, its
 * params: the call is still the lane's running one, `latest` did not supersede it, and its owners
 * have not left it. Any other settle drops what its body did, a releasing call's included.
 */
export const lands = ({ phase }: Cell, job: number): boolean =>
  phase._tag === "Running" && phase.job === job && !phase.call.superseded && !deserted(phase.call);
