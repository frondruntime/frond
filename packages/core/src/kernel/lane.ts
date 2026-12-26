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
import { landedAt, settledValuation, type Valuation } from "./validity";
import { hasValue } from "./value";
import { hasWaiter, idsOf, noWaiters, withoutWaiter } from "./waiters";

/**
 * P1 Ready + a queued call → Running; no queued call → Ready. The value keeps its valuation, and a
 * call that starts notes the marks its body is ordered under.
 */
const toReady = (
  cell: Cell,
  value: unknown,
  { validity, marks }: Valuation,
  inbox: ReadonlyArray<Call>,
  orders: Orders,
  mint: Mint
): Cell => {
  const [call, ...rest] = inbox;
  if (call !== undefined) {
    const job = mint();
    orders.push({ _tag: "Run", job, call });
    return {
      ...cell,
      phase: { _tag: "Running", value, validity, marks, ran: marks, job, call, inbox: rest },
    };
  }
  return { ...cell, phase: { _tag: "Ready", value, validity, marks } };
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
      return toReady(cell, phase.value, phase, admitted.inbox, orders, mint);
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

/** `call` without the callers `ids`, or `call` itself when none of them is on it. */
const without = (call: Call, ids: ReadonlyArray<number>): Call =>
  ids.some((id) => hasWaiter(call.callers, id))
    ? { ...call, callers: ids.reduce(withoutWaiter, call.callers) }
    : call;

/**
 * `phase` once the callers `ids` have left every call it holds: the running call, the queued ones,
 * of which one no caller waits on goes, and a releasing call. A call ends only when its last owner
 * has left, so one caller's leave never cancels work another still waits on.
 */
const hear = (phase: Phase, ids: ReadonlyArray<number>): Phase => {
  const releasing =
    "releasing" in phase && phase.releasing !== undefined
      ? { ...phase.releasing, callers: ids.reduce(withoutWaiter, phase.releasing.callers) }
      : undefined;
  const queued = (inbox: ReadonlyArray<Call>): ReadonlyArray<Call> =>
    inbox.flatMap((call) => {
      const kept = without(call, ids);
      return kept !== call && deserted(kept) ? [] : [kept];
    });
  switch (phase._tag) {
    case "Running":
      return { ...phase, call: without(phase.call, ids), inbox: queued(phase.inbox) };
    case "Acquiring":
      return { ...phase, inbox: queued(phase.inbox) };
    case "Closing":
      return releasing === undefined
        ? { ...phase, inbox: queued(phase.inbox) }
        : { ...phase, inbox: queued(phase.inbox), releasing };
    case "Disposed":
      return releasing === undefined ? phase : { ...phase, releasing };
    default:
      return phase;
  }
};

/**
 * A caller leaves its call, placer or joiner, running, queued or releasing. R46 Running + its last
 * caller aborts → its job is interrupted, and R36 settles it; R48 a caller leaves a queued call
 * another still waits on: the call stays; R49 the last one leaves: it goes, and an acquire under
 * way goes on; R47 a caller on none: nothing. A releasing call's caller only leaves it: its body
 * is already being interrupted, and its settle answers the callers still on it (R53).
 */
export const onAbort: Handler<"Abort"> = (cell, { caller: id }, orders) => {
  const { phase } = cell;
  const next = hear(phase, [id]);
  if (
    phase._tag === "Running" &&
    next._tag === "Running" &&
    next.call !== phase.call &&
    deserted(next.call) &&
    !next.call.superseded
  ) {
    orders.push({ _tag: "Interrupt", job: phase.job });
  }
  return { ...cell, phase: next };
};

/**
 * The lane released with the value the call found, valued as `valuation`; P1 takes the next queued
 * call.
 */
const released = (
  cell: Cell,
  phase: Extract<Phase, { readonly _tag: "Running" }>,
  valuation: Valuation,
  orders: Orders,
  mint: Mint
): Cell => toReady(cell, phase.value, valuation, phase.inbox, orders, mint);

/** R31 to R33: an attempt's own settle. */
const acquired = (
  cell: Cell,
  phase: Extract<Phase, { readonly _tag: "Acquiring" }>,
  exit: Exit,
  at: number,
  orders: Orders,
  mint: Mint
): Cell => {
  switch (exit._tag) {
    case "Success": {
      // R31 Acquiring + Success → Ready, the waiters read it, the value current from `at`, with no
      // mark of the incarnation before it; P1 runs a queued call
      const read: WaiterAnswer = { _tag: "Read", incarnation: cell.incarnation };
      answerWaiters(orders, phase.waiters, read);
      orders.push({ _tag: "Committed" });
      return toReady(cell, exit.value, landedAt(at), phase.inbox, orders, mint);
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

/**
 * The settle of `job` hears its callers `left` leave first, when it is the settle of the phase's
 * own job: their `Abort`, still behind it, could not reach it in time, and whether the call lands
 * turns on who is still on it. Any other settle is stale or releases a call that lands nothing, so
 * it hears nothing; the caller's own `Abort` prunes it later, and an answer to a caller already gone
 * goes nowhere.
 */
const heardBefore = (cell: Cell, job: number, left: ReadonlyArray<number> | undefined): Cell => {
  const { phase } = cell;
  const own = (phase._tag === "Running" || phase._tag === "Acquiring") && phase.job === job;
  return left === undefined || left.length === 0 || !own
    ? cell
    : { ...cell, phase: hear(phase, left) };
};

export const onSettled: Handler<"Settled"> = (start, intent, orders, mint) => {
  const { job, exit, left, at } = intent;
  const cell = heardBefore(start, job, left);
  const { phase } = cell;
  switch (phase._tag) {
    case "Acquiring": {
      if (phase.job !== job) {
        return cell; // R30 Acquiring + stale Settled: refused by the stamp
      }
      return acquired(cell, phase, exit, at, orders, mint);
    }
    case "Running": {
      if (phase.job !== job) {
        return cell; // R34 Running + stale Settled: refused by the stamp
      }
      const ids = idsOf(phase.call.callers);
      if (phase.call.superseded) {
        // R35 Running + superseded by `latest` → Ready unchanged, whatever its exit; it answers Superseded
        // and lands nothing, unless its call always marks (R62)
        answerCallers(orders, ids, superseded);
        const valuation = settledValuation(phase, exit, intent.word, at, false);
        return released(cell, phase, valuation, orders, mint);
      }
      // R36 Running + any settle → Ready with the value it had: a call never replaces the result.
      // One its callers all left lands nothing; any other moves the value's validity (R60, R61),
      // and one that always marks marks it either way (R62).
      answerCallers(orders, ids, { _tag: "Exit", exit: exit.exit });
      const valuation = settledValuation(phase, exit, intent.word, at, !deserted(phase.call));
      return released(cell, phase, valuation, orders, mint);
    }
    default:
      // R53 a releasing call's own settle answers its callers; R40 any other settle in Closing,
      // Failed, Empty, Ready or Disposed is a late settle of an ended incarnation's job
      return settleReleasing(cell, job, orders) ?? cell;
  }
};

/**
 * Whether the settle of `job` lands what its body did, its staged writes and, for a refresh, its
 * params: the call is still the lane's running one, `latest` did not supersede it, and its owners,
 * `left` among them, have not all left it. Any other settle drops what its body did, a releasing call's included.
 */
export const lands = (cell: Cell, job: number, left?: ReadonlyArray<number>): boolean => {
  const { phase } = heardBefore(cell, job, left);
  return (
    phase._tag === "Running" && phase.job === job && !phase.call.superseded && !deserted(phase.call)
  );
};

/**
 * Whether a stage the call on `job` closes may land now: the call is still the lane's running one
 * on the current incarnation. Unlike `lands`, a superseded call or one its callers all left still
 * qualifies, since its body still runs and a stage it closed is a fact it recorded; a call whose
 * incarnation is closing does not.
 */
export const live = (cell: Cell, job: number): boolean =>
  cell.phase._tag === "Running" && cell.phase.job === job;
