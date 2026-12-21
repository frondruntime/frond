// Declared below both the kernel and the public `Outcome` modules, so the kernel's `Settled` and
// the `reason` of an interrupted `Frond.ReadError` or `Frond.Outcome` name one union and neither
// layer imports the other.

/**
 * Why work ended with nothing to show, as a value: the one declaration of the `reason` of an
 * `Interrupted` `Frond.ReadError` and of an `Interrupted` `Frond.Outcome`. The caller's own fiber
 * being interrupted is never one of these: that is the caller's interruption, not an answer.
 * `AcquireInterrupted` is written by an acquire that ended in an interruption the kernel did not
 * perform. `Superseded` answers a call superseded under `latest` admission, and `Rejected` a call
 * refused by operation admission; admission produces both. `Aborted` answers a read whose
 * `AbortSignal` aborted, written by the promise adapter, never by the kernel: a reader or caller
 * that leaves is not answered, since its fiber is already gone. `Stopped` answers a call the
 * runtime's stop ended or refused: the kernel answers it to a call its disposal ends, and the
 * runtime to a call made after `stop`.
 */
export type InterruptReason =
  | "Evicted"
  | "AcquireInterrupted"
  | "Superseded"
  | "Aborted"
  | "Rejected"
  | "Stopped";
