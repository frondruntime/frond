// Demand is one count, derived and never stored, so no counter can drift from the cell: the
// waiters and the queued calls, kept apart because neither implies the other. A waiter is answered
// or waits for the value (R1 to R6f), and the last demand to leave an acquire closes it (R7 to R9).
import { aborted, answerWaiter } from "./answer";
import type { Cell, Handler, Orders } from "./cell";
import { close, toEmpty } from "./close";
import { hasWaiter, waitersOf, withoutWaiter, withWaiter } from "./waiters";

export const demandOf = ({ phase }: Cell): number =>
  ("waiters" in phase ? phase.waiters.size : 0) + ("inbox" in phase ? phase.inbox.length : 0);

/** R8: an acquire the last demand left closes; R9: other demand keeps it. */
export const closeWhenUndemanded = (left: Cell, orders: Orders): Cell =>
  left.phase._tag === "Acquiring" && demandOf(left) === 0 ? close(left, "Withdrawn", orders) : left;

export const onDemand: Handler<"Demand"> = (cell, intent, orders) => {
  const { phase } = cell;
  if (phase._tag === "Disposed") {
    answerWaiter(orders, intent.waiter, { _tag: "Interrupted", reason: "Stopped" }); // R5
    return cell;
  }
  switch (phase._tag) {
    case "Empty":
      return toEmpty(cell, { waiters: waitersOf(intent.waiter), inbox: [] }, orders); // R1
    case "Acquiring": // R2
    case "Closing": // R4 waits for the close
      return { ...cell, phase: { ...phase, waiters: withWaiter(phase.waiters, intent.waiter) } };
    case "Failed":
      // R6f Failed + Demand answers the failure, decided here as R11 does, so a Retry stepped
      // before the waiter resumes cannot change it; R4f: so does Failed{closing}
      answerWaiter(orders, intent.waiter, { _tag: "Failure", failure: phase.failure });
      return cell;
    case "Ready":
    case "Running":
      // R6 Ready or Running + Demand: an answer job reads the cell when it runs
      answerWaiter(orders, intent.waiter, { _tag: "Read", incarnation: cell.incarnation });
      return cell;
    default: {
      const unreachable: never = phase;
      return unreachable;
    }
  }
};

export const onWithdraw: Handler<"Withdraw"> = (cell, intent, orders) => {
  const { phase } = cell;
  if (!("waiters" in phase) || !hasWaiter(phase.waiters, intent.waiter)) {
    return cell; // R7 a waiter already answered withdraws: nothing
  }
  answerWaiter(orders, intent.waiter, aborted);
  // R8 Acquiring + last demand withdrawn → Closing; R9 other demand stays
  return closeWhenUndemanded(
    {
      ...cell,
      phase: { ...phase, waiters: withoutWaiter(phase.waiters, intent.waiter) },
    },
    orders
  );
};
