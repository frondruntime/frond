// An instance's result validity: when its value goes stale, and the one refresh a stale value
// starts. The kernel knows nothing of it; the runtime keeps it beside the cell and writes its state
// in each job's one update, with the value, so no reader sees a value that landed still marked
// stale.
//
// The value goes stale when the app marks it, or, under a time-bound policy, once `staleAfter` has
// passed since it landed. Nothing runs on the clock: a read notices the time, so a time-bound
// value turns stale at the first read after `staleAfter`. A read of a stale value answers it at
// once and starts one refresh, pinned to the incarnation that holds it, so it never reaches the
// key's next instance. Marking a watched value stale starts the refresh at once, since a watcher
// is a reader that will not read again, and a watcher arriving at a stale value starts it too. A
// stale refresh that fails holds, starting nothing more, until the value is marked stale again
// or, under a time-bound policy, until `staleAfter` has passed since it failed, so a render loop
// cannot hammer a failing fetch. A landing, the acquire's or any refresh's, makes the value
// current.
import { Source } from "@frondruntime/sorus-effect";
import { Effect, type Scope } from "effect";
import type { Intent } from "../kernel/cell";
import { hasValue } from "../kernel/value";
import type { ErasedValidity } from "../validity";
import {
  fork,
  type InstanceState,
  mayCommit,
  newestRefresh,
  stateOf,
  validityBoxOf,
} from "./instanceState";
import type { Jobs } from "./job";
import { routeRefresh } from "./refreshRouting";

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
 * A call settled, in its job: one whose body marked the value current makes it current from now
 * when the body succeeded while the call may still commit, its stage landed, and nothing marked it
 * stale since.
 */
export const settleCurrentMark = <A>(shared: InstanceState<A>, intent: Intent): void => {
  if (intent._tag !== "Settled") {
    return;
  }
  const marks = shared.currentMarks?.get(intent.job);
  if (marks === undefined) {
    return;
  }
  shared.currentMarks?.delete(intent.job);
  if (
    intent.exit._tag === "Success" &&
    mayCommit(shared, intent.job) &&
    hasValue(shared.cell.phase) &&
    marks === shared.staleMarks
  ) {
    shared.currentFrom = shared.clock.currentTimeMillisUnsafe();
    shared.heldAt = undefined;
    becomeCurrent(shared, "confirm");
  }
};

/**
 * Run in a read's job: notices a time-bound value gone stale, and answers what starts the refresh
 * the read owes once the job has run, if one is owed and none is in flight. The refresh is pinned
 * to the incarnation that holds the value, and forked once the job has run, so it never runs on
 * the job's stack.
 */
export const noticeStale = <A>(shared: InstanceState<A>, jobs: Jobs): (() => void) | undefined => {
  const { rule } = shared;
  const { phase } = shared.cell;
  if (rule.policy === "static" || !hasValue(phase)) {
    return undefined;
  }
  if (rule.policy === "timeBound") {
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
  if (
    shared.staleAt === undefined ||
    shared.heldAt !== undefined ||
    newestRefresh(phase) !== undefined
  ) {
    return undefined;
  }
  const incarnation = shared.cell.incarnation;
  return () => {
    fork(shared.context, Effect.ignore(routeRefresh(shared, jobs, undefined, incarnation)));
  };
};

// Posts a job that runs `change` and commits, then runs what it answers, then `done`.
const postChange = (
  jobs: Jobs,
  label: string,
  change: () => (() => void) | undefined,
  done?: () => void
): void => {
  let starting: (() => void) | undefined;
  jobs.postSteps(
    label,
    (commits) => {
      starting = change();
      jobs.touch(commits);
    },
    () => {
      starting?.();
      done?.();
    }
  );
};

const invalidate = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation?: number
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    postChange(
      jobs,
      "Invalidate",
      () => change(shared, jobs, incarnation),
      () => resume(Effect.void)
    );
  });

// Marks the value stale from now, unless it is stale already, and lifts a hold; a value watched
// owes its refresh at once. One that `incarnation` no longer holds is left as it is. A refresh
// already running fetched before the mark, so its landing leaves the value stale: a watched value
// waits for it, then owes the next.
const change = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation: number | undefined
): (() => void) | undefined => {
  const { phase } = shared.cell;
  if (!hasValue(phase) || (incarnation !== undefined && incarnation !== shared.cell.incarnation)) {
    return undefined;
  }
  becomeStale(shared, shared.clock.currentTimeMillisUnsafe(), "invalidate");
  shared.markedJob = shared.cell.jobs;
  shared.staleMarks += 1;
  shared.heldAt = undefined;
  if (!shared.watching) {
    return undefined;
  }
  if (newestRefresh(phase) === undefined) {
    return noticeStale(shared, jobs);
  }
  const holding = shared.cell.incarnation;
  return () => {
    fork(
      shared.context,
      Effect.andThen(
        Effect.ignore(routeRefresh(shared, jobs, undefined, holding)),
        Effect.sync(() => postChange(jobs, "Watched", () => noticeStale(shared, jobs)))
      )
    );
  };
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

/**
 * An operation call's own validity, with `confirm`: `confirm` notes the call, applied as
 * it lands, and the body's `invalidate` after it drops the note, so the body's last word wins.
 */
export const callValidity = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation: number,
  job: number
): ErasedValidity =>
  shared.rule.policy === "static"
    ? { state: validityBoxOf(shared) }
    : {
        state: validityBoxOf(shared),
        invalidate: Effect.andThen(
          Effect.sync(() => {
            shared.currentMarks?.delete(job);
          }),
          invalidate(shared, jobs, incarnation)
        ),
        confirm: Effect.sync(() => {
          shared.currentMarks ??= new Map();
          shared.currentMarks.set(job, shared.staleMarks);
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
              postChange(jobs, "Watched", () => noticeStale(shared, jobs));
              return () => {
                shared.watching = false;
              };
            })
          ),
          (remove) => Effect.sync(remove)
        )
      );
