// Every transition answers the same way: one order per waiter or caller, each of the kind its
// recipient takes, so an interpreter never meets an answer its recipient cannot read. A call's
// callers are the ones still on it: one that left was answered as it left.
import type { Call, CallerAnswer, Orders, WaiterAnswer } from "./cell";
import { idsOf, type Waiters } from "./waiters";

/** The answer of a waiter or a caller that left on its own. */
export const aborted: WaiterAnswer & CallerAnswer = { _tag: "Interrupted", reason: "Aborted" };

export const answerWaiter = (orders: Orders, to: number, answer: WaiterAnswer): void => {
  orders.push({ _tag: "AnswerWaiter", to, answer });
};

/** Each waiter, in the order it came, is told `answer`. */
export const answerWaiters = (orders: Orders, waiters: Waiters, answer: WaiterAnswer): void => {
  for (const to of idsOf(waiters)) {
    answerWaiter(orders, to, answer);
  }
};

export const answerCallers = (
  orders: Orders,
  ids: ReadonlyArray<number>,
  answer: CallerAnswer
): void => {
  for (const to of ids) {
    orders.push({ _tag: "AnswerCaller", to, answer });
  }
};

export const callers = (calls: ReadonlyArray<Call>): ReadonlyArray<number> =>
  calls.flatMap((call) => call.callers);
