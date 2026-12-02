// Declared below both the kernel and the public `Outcome` modules, so the kernel's `Settled` and
// the `reason` of an interrupted `Frond.ReadError` or `Frond.Outcome` name one union and neither
// layer imports the other.

/**
 * Why work ended with nothing to show, as a value: the one declaration of the `reason` of an
 * `Interrupted` `Frond.ReadError` and of an `Interrupted` `Frond.Outcome`. The caller's own fiber
 * being interrupted is never one of these: that is the caller's interruption, not an answer.
 * `Withdrawn` is written by the withdrawal of an attempt's last waiter, and `AcquireInterrupted` by
 * an acquire that ended in an interruption the kernel did not perform. `Superseded` answers a call
 * superseded under `latest` admission, and `Rejected` a call refused by operation admission;
 * admission produces both. `Aborted` answers a waiter or caller that left on its own: the kernel
 * writes it in the step for the `Withdraw` or `Abort` intent that the layer above posts when its
 * reader or caller goes, and `Stopped` a call the runtime's stop ended or refused: the kernel
 * answers it to a call its disposal ends, and the runtime to a call made after `stop`.
 */
export type InterruptReason =
  | "Evicted"
  | "Withdrawn"
  | "AcquireInterrupted"
  | "Superseded"
  | "Aborted"
  | "Rejected"
  | "Stopped";
