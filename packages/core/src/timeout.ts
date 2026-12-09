// Every acquire, refresh and operation declares its timeout in the options after its body: a
// duration, or `"unbounded"` for work with no bound, such as one that waits on a person. Nothing
// has a default and nothing inherits one, so a body that declares none does not compile, and one
// built without it throws where it is declared. A live body and a workflow
// declare none: a live body runs for its incarnation, and a workflow's steps are bounded where
// they call. Past the timeout the body is interrupted, its own cleanup runs, and the work fails
// with `TimedOut`, a typed failure like any other the body declares: a read, a call or a refresh
// answers it as `Failed`, reported as one a retry may cure, and a failed acquire stands until a
// retry. Work declared `"unbounded"` cannot fail with `TimedOut` but by a step it bounds itself
// with `timeout`. The timeout counts the body's own run: an acquire's starts once its dependencies
// are read, and a call's once the lane runs it, not while it waits in the queue.
import { Data, Duration, Effect } from "effect";
import { type Classification, classification } from "./failure";

/** The work ran past the timeout its body declared, and was interrupted. */
export class TimedOut extends Data.TaggedError("TimedOut")<{
  /** The timeout the body declared. */
  readonly timeout: Duration.Duration;
}> {
  override get message(): string {
    return `frond: the work ran past its timeout of ${Duration.format(this.timeout)}`;
  }

  // A later attempt may finish in time, and a hang is worth hearing of. A body cannot wrap its
  // own timeout, so this entry is fixed; a wrap around a step bounded by `timeout` names its own.
  [classification](): Classification<TimedOut> {
    return { recovery: "retry", report: "report" };
  }
}

/**
 * A duration a step may be bounded by: any Effect duration but an infinite one, which is spelled
 * `"unbounded"` where a body may declare no bound.
 */
export type Bound = Exclude<Duration.Input, "Infinity" | "-Infinity">;

/** The timeout an acquire, a refresh or an operation declares: a duration, or `"unbounded"`. */
export type Timeout = Bound | "unbounded";

/** The failure a body adds by declaring a timeout `T`: none when it is `"unbounded"`. */
export type TimedOutOf<T> = [T] extends ["unbounded"] ? never : TimedOut;

/** The value a declaration reads as no timeout. */
export const unbounded = "unbounded";

/**
 * Reads a declared timeout once, where it is declared, so a bad one is refused before any body
 * runs: a declaration that names none throws a `TypeError`, and zero, a negative duration and
 * infinity throw a `RangeError`. `"unbounded"` reads as none.
 */
export const timeoutOf = (
  declared: Timeout | undefined,
  where: string
): Duration.Duration | undefined => {
  if (declared === undefined) {
    throw new TypeError(
      `frond: ${where} declares no timeout; give it a duration, or "unbounded" for none`
    );
  }
  if (declared === unbounded) {
    return undefined;
  }
  const timeout = Duration.fromInputUnsafe(declared);
  if (!(Duration.isFinite(timeout) && Duration.isPositive(timeout))) {
    throw new RangeError(
      `frond: ${where} declares a timeout that is not a positive finite duration; ` +
        `"unbounded" declares none`
    );
  }
  return timeout;
};

/**
 * How long an incarnation's close may run: a duration, or `"unbounded"` for no limit. A runtime
 * declares one for every node, and a node's acquire may declare its own in its place.
 */
export type CloseLimit = Duration.Duration | typeof unbounded;

/**
 * Reads a declared close limit once, where it is declared, refusing a missing or bad one as
 * `timeoutOf` does.
 */
export const closeLimitOf = (declared: Timeout | undefined, where: string): CloseLimit =>
  timeoutOf(declared, where) ?? unbounded;

/** Bounds `body` by `timeout`, failing with `TimedOut` once the body has been interrupted. */
export const bounded = <A, E, R>(
  body: Effect.Effect<A, E, R>,
  timeout: Duration.Duration | undefined
): Effect.Effect<A, E | TimedOut, R> =>
  timeout === undefined
    ? body
    : Effect.timeoutOrElse(body, {
        duration: timeout,
        orElse: () => Effect.fail(new TimedOut({ timeout })),
      });

/**
 * Bounds one step of a body by `duration`: past it the step is interrupted, its cleanup runs, and
 * it fails with `TimedOut`, as a declared timeout does. It is how work declared `"unbounded"`
 * bounds the part of it that should end, such as the request after a person answers. A duration
 * that is not positive and finite dies with a `RangeError`.
 */
export const timeout = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  duration: Bound
): Effect.Effect<A, E | TimedOut, R> =>
  Effect.suspend(() => bounded(effect, timeoutOf(duration, "Frond.timeout")));
