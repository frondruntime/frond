// An instance's result validity: when its value goes stale, and the one refresh a stale value
// starts. The kernel knows nothing of it; the runtime keeps it beside the cell and writes its state
// in each job's one update, with the value, so no reader sees a value that landed still marked
// stale.
//
// The value goes stale when the app marks it, or, under a time-bound policy, once `staleAfter` has
// passed since it landed. Nothing runs on the clock: a read notices the time, so a time-bound
// value turns stale at the first read after `staleAfter`. A read of a stale value answers it at
// once and starts one refresh, pinned to the incarnation that holds it, so it never reaches the
// key's next instance. A watched value is decided as each job on its instance ends, since a
// watcher is a reader that will not read again: one left stale, not held, with no refresh in
// flight starts its refresh then, whether the job marked it, landed a refresh that fetched before
// the mark, let a queued refresh go, or brought a new watcher. A stale refresh that fails holds, starting nothing more, until the value is marked stale again
// or, under a time-bound policy, until `staleAfter` has passed since it failed, so a render loop
// cannot hammer a failing fetch. A landing, the acquire's or any refresh's, makes the value
// current.
import { Source } from "@frondruntime/sorus-effect";
import { Context, Effect, type Scope, Tracer } from "effect";
import { hasValue } from "../kernel/value";
import type { ErasedValidity } from "../validity";
import {
  type CallWord,
  type HeldCall,
  type InstanceState,
  newestRefresh,
  stateOf,
  validityBoxOf,
} from "./instanceState";
import type { Jobs } from "./job";
import { refreshRequest } from "./refreshRouting";

// The machine has two states, Current and Stale, and these two functions are its only
// transitions: each moves the value the instance holds, and each move is an event. There is no
// Refreshing state: nothing knows ahead whether a call will make the value current, and a refresh
// a stale read asks for joins the one in flight.

/** Moves the value the instance holds to Stale from `at`; one already stale stays as it was. */
export const becomeStale = <A>(
  shared: InstanceState<A>,
  at: number,
  by: "invalidate" | "staleAfter"
): void => {
  if (shared.staleAt !== undefined) {
    return;
  }
  shared.staleAt = at;
  shared.trace.validityChanged(shared.cell.incarnation, "Stale", by);
};

/** Moves the value the instance holds to Current; one already current stays as it was. */
export const becomeCurrent = <A>(shared: InstanceState<A>, by: "refresh" | "confirm"): void => {
  if (shared.staleAt === undefined) {
    return;
  }
  shared.staleAt = undefined;
  shared.trace.validityChanged(shared.cell.incarnation, "Current", by);
};

/** A refresh failed: one that failed on a stale value holds from now. */
export const holdValidity = <A>(shared: InstanceState<A>): void => {
  if (shared.staleAt !== undefined) {
    shared.heldAt = shared.clock.currentTimeMillisUnsafe();
  }
};

/**
 * Applies the last validity word of an operation call that landed, in its settle's job, once its
 * stage has landed: `invalidate` marks the value stale as the handle's `invalidate` does; `confirm`
 * makes the value current from now, unless a mark from elsewhere came after it.
 */
export const landWord = <A>(shared: InstanceState<A>, word: CallWord): void => {
  if (word._tag === "Invalidate") {
    change(shared, undefined);
    return;
  }
  if (word.marks === shared.staleMarks) {
    shared.currentFrom = shared.clock.currentTimeMillisUnsafe();
    shared.heldAt = undefined;
    becomeCurrent(shared, "confirm");
  }
};

/**
 * Run in a read's job: notices a time-bound value gone stale, and answers what starts the refresh
 * the read owes once the job has run. A watched instance's refresh is owed by every job that leaves
 * its value stale, so `owedRefresh` starts that one as the read's job ends, and the read starts
 * none of its own.
 */
export const noticeStale = <A>(shared: InstanceState<A>, jobs: Jobs): (() => void) | undefined => {
  const { rule } = shared;
  if (rule.policy === "timeBound" && hasValue(shared.cell.phase)) {
    const now = shared.clock.currentTimeMillisUnsafe();
    if (
      shared.staleAt === undefined &&
      shared.currentFrom !== undefined &&
      now >= shared.currentFrom + rule.staleAfter
    ) {
      becomeStale(shared, shared.currentFrom + rule.staleAfter, "staleAfter");
    }
    if (shared.heldAt !== undefined && now >= shared.heldAt + rule.staleAfter) {
      shared.heldAt = undefined;
    }
  }
  return shared.watching ? undefined : owedRefresh(shared, jobs);
};

/**
 * Answers what starts the refresh the instance's value owes now, if it owes one: a value that is
 * stale, not held by a refresh that failed on it, with no refresh in flight. Run as each job on a
 * watched instance ends, it decides from the cell whatever the job did, so a refresh that landed
 * a value marked while it ran, a queued refresh whose caller left, and a mark with no refresh in
 * flight each leave the value owing one, and a failed refresh's hold owes none until it lifts.
 *
 * What it answers posts the refresh's own job at once, pinned to the incarnation that holds the
 * value, so it never reaches the key's next instance. That job places the refresh, and runs
 * before any refresh body or landing a later job could start: every other job that finds the value
 * still owing posts its refresh before this one's body can run, so it joins it in the lane, as a
 * refresh aimed at the params in flight does, and one refresh fetches for one stale value.
 */
export const owedRefresh = <A>(shared: InstanceState<A>, jobs: Jobs): (() => void) | undefined => {
  const { phase, incarnation } = shared.cell;
  if (
    shared.rule.policy === "static" ||
    !hasValue(phase) ||
    shared.staleAt === undefined ||
    shared.heldAt !== undefined ||
    newestRefresh(phase) !== undefined
  ) {
    return undefined;
  }
  const parent = Context.getOrUndefined(shared.context, Tracer.ParentSpan);
  return () => {
    refreshRequest(shared, jobs, undefined, parent, incarnation)(() => undefined);
  };
};

const invalidate = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation?: number
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    jobs.postSteps(
      "Invalidate",
      (commits) => {
        change(shared, incarnation);
        jobs.touch(commits);
      },
      () => resume(Effect.void)
    );
  });

// Marks the value stale from now, unless it is stale already, and lifts a hold. One that
// `incarnation` no longer holds is left as it is. A watched value's refresh is started by the job
// the mark is made in as it ends, through `owedRefresh`, or, when a refresh is in flight, by the
// job that leaves the value still stale with none: a refresh running before the mark lands it
// stale, while one still queued runs after the mark and lands it current.
const change = <A>(shared: InstanceState<A>, incarnation: number | undefined): void => {
  if (
    !hasValue(shared.cell.phase) ||
    (incarnation !== undefined && incarnation !== shared.cell.incarnation)
  ) {
    return;
  }
  becomeStale(shared, shared.clock.currentTimeMillisUnsafe(), "invalidate");
  shared.markedJob = shared.cell.jobs;
  shared.staleMarks += 1;
  shared.heldAt = undefined;
};

/**
 * The validity a handle, a body or a dependent sees, its `invalidate` pinned to `incarnation` when
 * one is given; one with no `invalidate` for a static node.
 */
export const validityFor = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation?: number
): ErasedValidity =>
  shared.rule.policy === "static"
    ? { state: validityBoxOf(shared) }
    : { state: validityBoxOf(shared), invalidate: invalidate(shared, jobs, incarnation) };

const invalidated: CallWord = { _tag: "Invalidate" };

/**
 * An operation call's own validity. Its `invalidate` and `confirm` only note a word on what the
 * call holds, which `held` answers while the call may still land; the body's last word wins, and
 * `landWord` applies it where the call lands, with its staged writes, so a call that fails, is
 * interrupted or superseded, loses its callers, or is let go at the close limit marks nothing.
 * Its `state` reads the value's validity as it stands, which the call's own word has not moved.
 */
export const callValidity = <A>(
  shared: InstanceState<A>,
  held: () => HeldCall | undefined
): ErasedValidity =>
  shared.rule.policy === "static"
    ? { state: validityBoxOf(shared) }
    : {
        state: validityBoxOf(shared),
        invalidate: Effect.sync(() => {
          const holding = held();
          if (holding !== undefined) {
            holding.word = invalidated;
          }
        }),
        confirm: Effect.sync(() => {
          const holding = held();
          if (holding !== undefined) {
            holding.word = { _tag: "Confirm", marks: shared.staleMarks };
          }
        }),
      };

/** Notes in the instance's scope whether anything watches its state; nothing for a static node. */
export const watchValidity = <A>(
  shared: InstanceState<A>,
  jobs: Jobs
): Effect.Effect<void, never, Scope.Scope> =>
  shared.rule.policy === "static"
    ? Effect.void
    : Effect.asVoid(
        Effect.acquireRelease(
          Effect.sync(() =>
            Source.onObserved(stateOf(shared), () => {
              shared.watching = true;
              // The job notices a time-bound value gone stale; as it ends, `owedRefresh` starts
              // the refresh a stale value owes its new watcher.
              jobs.postSteps("Watched", (commits) => {
                noticeStale(shared, jobs);
                jobs.touch(commits);
              });
              return () => {
                shared.watching = false;
              };
            })
          ),
          (remove) => Effect.sync(remove)
        )
      );
