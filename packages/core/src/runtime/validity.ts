// An instance's result validity: when its value goes stale, and the one refresh a stale value
// starts. The validity lives with the value in the cell, which moves it; the runtime owns the clock
// and the policy, sends each mark and each lapse of time as an intent carrying the time, and writes
// the state in each job's one update, with the value, so no reader sees a value that landed still
// marked stale.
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
import { Effect } from "effect";
import type { Cell, Intent, Phase, Word } from "../kernel/cell";
import { hasValue } from "../kernel/value";
import { refreshName } from "../node";
import type { ErasedValidity, ValidityCause } from "../validity";
import {
  addCall,
  type CallRecord,
  type InstanceState,
  marksOf,
  newestRefresh,
  stateOf,
  validityIn,
  validityStateOf,
} from "./instanceState";
import type { Commits, Jobs } from "./job";
import { baseParams } from "./refreshRouting";

// A handle sees two states, Current and Stale, and each move between them is an event, which the
// job that steps it emits. `Held` is a stale value whose refresh failed, which starts no refresh
// until its hold lifts; a handle sees it as Stale, so neither the hold nor its lifting is an event.
// There is no Refreshing state: nothing knows ahead whether a call will make the value current, and
// a refresh a stale read asks for joins the one in flight.

/** What moved the value between Current and Stale in a step of `intent` from `before`. */
const causeOf = (intent: Intent, before: Phase, becameStale: boolean): ValidityCause =>
  intent._tag === "Elapse"
    ? "staleAfter"
    : becameStale
      ? "invalidate"
      : before._tag === "Running" && before.call.kind === "refresh"
        ? "refresh"
        : "confirm";

/**
 * Emits the validity event a step from `before` to `after` made, as the step of `intent`: one
 * only when the same incarnation holds a value on both sides and it moved between Current and
 * Stale. A value that lands current or goes with its incarnation is no move.
 */
export const traceValidity = <A>(
  shared: InstanceState<A>,
  intent: Intent,
  before: Cell,
  after: Cell
): void => {
  const was = validityIn(before);
  const now = validityIn(after);
  if (was === undefined || now === undefined || before.incarnation !== after.incarnation) {
    return;
  }
  const becameStale = now._tag !== "Current";
  if ((was._tag !== "Current") === becameStale) {
    return;
  }
  shared.trace.validityChanged(
    after.incarnation,
    becameStale ? "Stale" : "Current",
    causeOf(intent, before.phase, becameStale)
  );
};

/**
 * Run in a read's job: notices a time-bound value gone stale, and answers what starts the refresh
 * the read owes once the job has run. A watched instance's refresh is owed by every job that leaves
 * its value stale, so `owedRefresh` starts that one as the read's job ends, and the read starts
 * none of its own.
 */
export const noticeStale = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  commits: Commits
): (() => void) | undefined => {
  const { rule } = shared;
  const validity = validityIn(shared.cell);
  if (rule.policy === "timeBound" && validity !== undefined) {
    const now = shared.clock.currentTimeMillisUnsafe();
    const stale =
      validity._tag === "Current" && now >= validity.from + rule.staleAfter
        ? validity.from + rule.staleAfter
        : undefined;
    const lift = validity._tag === "Held" && now >= validity.heldAt + rule.staleAfter;
    if (stale !== undefined || lift) {
      jobs.apply({ _tag: "Elapse", stale, lift }, commits);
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
 * value, so it never reaches the key's next instance. Until that job runs, other reads and
 * watchers of this incarnation share the post. Once it runs, the lane tracks the refresh.
 * A post from an earlier incarnation must leave a newer one's place alone.
 */
export const owedRefresh = <A>(shared: InstanceState<A>, jobs: Jobs): (() => void) | undefined => {
  const { phase, incarnation } = shared.cell;
  if (
    shared.rule.policy === "static" ||
    !hasValue(phase) ||
    phase.validity._tag !== "Stale" ||
    newestRefresh(phase) !== undefined
  ) {
    return undefined;
  }
  return () => {
    if (shared.postedRefresh === incarnation) {
      return;
    }
    shared.postedRefresh = incarnation;
    jobs.postBuilt(refreshName, () => {
      if (shared.postedRefresh === incarnation) {
        shared.postedRefresh = undefined;
      }
      const params = baseParams(shared);
      return addCall(
        shared,
        undefined,
        "refresh",
        refreshName,
        params,
        "latest",
        false,
        incarnation
      );
    });
  };
};

// Marks the value stale from now, in a job of its own, unless it is stale already, and lifts a
// hold; the cell leaves one that `incarnation` no longer holds as it is. A watched value's refresh
// is started by the job the mark is made in as it ends, through `owedRefresh`, or, when a refresh is
// in flight, by the job that leaves the value still stale with none: a refresh running before the
// mark lands it stale, while one still queued runs after the mark and lands it current.
const invalidate = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  incarnation?: number
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    jobs.postBuilt(
      "Invalidate",
      () => {
        const at = shared.clock.currentTimeMillisUnsafe();
        return incarnation === undefined
          ? { _tag: "Invalidate", at }
          : { _tag: "Invalidate", at, incarnation };
      },
      () => resume(Effect.void)
    );
  });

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
    ? { state: validityStateOf(shared) }
    : { state: validityStateOf(shared), invalidate: invalidate(shared, jobs, incarnation) };

const invalidated: Word = { _tag: "Invalidate" };

/**
 * An operation call's own validity. Its `invalidate` and `confirm` only note a word on what the
 * call holds, which `held` answers while the call may still land; the body's last word wins, and
 * the cell applies it where the call lands, with its staged writes, so a call that fails, is
 * interrupted or superseded, loses its callers, or is let go at the close limit marks nothing.
 * Its `state` reads the value's validity as it stands, which the call's own word has not moved.
 */
export const callValidity = <A>(
  shared: InstanceState<A>,
  held: () => CallRecord | undefined
): ErasedValidity =>
  shared.rule.policy === "static"
    ? { state: validityStateOf(shared) }
    : {
        state: validityStateOf(shared),
        invalidate: Effect.sync(() => {
          const holding = held();
          if (holding !== undefined) {
            holding.word = invalidated;
          }
        }),
        confirm: Effect.sync(() => {
          const holding = held();
          if (holding !== undefined) {
            holding.word = { _tag: "Confirm", marks: marksOf(shared) };
          }
        }),
      };

/**
 * Notes whether anything watches the instance's state; nothing for a static node. The hook lives
 * on the state's own source, which the graph reaches only while something watches it, so it is
 * installed once for the instance's life and goes with it.
 */
export const watchValidity = <A>(shared: InstanceState<A>, jobs: Jobs): void => {
  if (shared.rule.policy === "static") {
    return;
  }
  Source.onObserved(stateOf(shared), () => {
    shared.watching = true;
    // The job notices a time-bound value gone stale; as it ends, `owedRefresh` starts the refresh
    // a stale value owes its new watcher.
    jobs.postSteps("Watched", (commits) => {
      noticeStale(shared, jobs, commits);
      jobs.touch(commits);
    });
    return () => {
      shared.watching = false;
    };
  });
};
