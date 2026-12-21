// Demand is one count, derived and never stored, so no counter can drift from the cell: the
// waiters and the queued calls, kept apart because neither implies the other. A waiter is answered
// or waits for the value (R1 to R6f). A waiter never leaves: the acquire it started is the
// node's, and runs to its end once nothing waits on it.
import { answerWaiter } from "./answer";
import type { Cell, Handler } from "./cell";
import { toEmpty } from "./close";
import { waitersOf, withWaiter } from "./waiters";

export const demandOf = ({ phase }: Cell): number =>
  ("waiters" in phase ? phase.waiters.size : 0) + ("inbox" in phase ? phase.inbox.length : 0);

export const onDemand: Handler<"Demand"> = (cell, intent, orders, mint) => {
  const { phase } = cell;
  if (phase._tag === "Disposed") {
    answerWaiter(orders, intent.waiter, { _tag: "Interrupted", reason: "Stopped" }); // R5
    return cell;
  }
  switch (phase._tag) {
    case "Empty":
      return toEmpty(cell, { waiters: waitersOf(intent.waiter), inbox: [] }, orders, mint); // R1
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
