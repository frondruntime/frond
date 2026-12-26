// Refresh routing: where a refresh goes, and when the params it aims at land.
//
// A refresh is a call named `refresh` that aims at params: the whole params it was handed, or, when
// handed none, those of the newest refresh in flight, else the instance's own. Where it goes is
// decided in its job, from the cell the job meets. An acquire, begun or next, already aiming at
// them, with no refresh in flight, is read as it is, whatever waits on it; an `Idle` instance that
// no earlier request still waits on takes the params at once and acquires with them; anything else is a call in the lane under `latest`, whose call text is the params
// text: it joins a refresh in flight that aims at the same params and supersedes one that aims
// elsewhere, and runs after the requests issued before it. The params a refresh aims at become the
// instance's once its body succeeds while it is still the lane's call, or at once on an `Idle`
// instance nothing waits on, whose acquire fetches with them however it ends; a refresh that fails
// records its failure until the incarnation ends. A `Failed` instance handed other params retries
// with them in the same job, and the refresh waits on that acquire as a read does: a `Failed` cell
// holds no earlier request, since it answers each with its failure as it arrives.
import { Effect, type Tracer } from "effect";
import type { Call, Intent } from "../kernel/cell";
import { demandOf } from "../kernel/demand";
import type { Canonical } from "../key";
import { refreshName } from "../node";
import type { ReadError } from "./answer";
import {
  addCall,
  addWaiter,
  type InstanceState,
  leaveCall,
  newestRefresh,
  newId,
} from "./instanceState";
import type { Commits, Jobs } from "./job";
import type { Request } from "./request";
import { withCallerSpan } from "./spans";
import { takingPlain } from "./takingPlain";

/**
 * Answers what `then` makes of a refresh's params in their canonical form, or of `undefined` when
 * it was handed none. Params that are not plain data, or any params handed to a node that declares
 * none, die with a `TypeError` before `then` runs, so the caller's bug answers the same whatever
 * state the node or the runtime is in.
 */
export const takingParams = <A, E>(
  declared: boolean,
  params: unknown,
  then: (taken: Canonical | undefined) => Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  declared || params === undefined
    ? takingPlain("params", params, then)
    : Effect.die(new TypeError("frond: a refresh was handed params, but its node declares none"));

/** The params a refresh call aims at, in their canonical form. */
export const paramsOf = (call: Call): Canonical => ({ text: call.text, value: call.input });

// The params the newest refresh in flight aims at, or the instance's own when none is.
export const baseParams = <A>(shared: InstanceState<A>): Canonical => {
  const newest = newestRefresh(shared.cell.phase);
  return newest === undefined ? shared.params : paramsOf(newest);
};

// A refresh made where `parent` was the current span, which a refresh in the lane hangs off.
const refreshFrom =
  <A>(
    shared: InstanceState<A>,
    jobs: Jobs,
    aimed: Canonical | undefined,
    incarnation: number | undefined,
    parent: Tracer.AnySpan | undefined
  ): Request<void> =>
  (resume) => {
    let left = false;
    let waiter: number | undefined;
    let caller: number | undefined;
    const asDemand = (): Intent => {
      waiter = addWaiter(shared, (answer) => resume(Effect.asVoid(answer)));
      return { _tag: "Demand", waiter };
    };
    const build = (commits: Commits): Intent | undefined => {
      if (left) {
        return undefined;
      }
      const { phase } = shared.cell;
      const target = aimed ?? baseParams(shared);
      if (incarnation === undefined) {
        // A refresh aimed at the params the next or current acquire fetches with, with no refresh
        // in flight to aim elsewhere, reorders nothing, so it waits on that acquire as a read does,
        // whatever waits before it.
        const aimsAtAcquire =
          newestRefresh(phase) === undefined && target.text === shared.params.text;
        if (
          (phase._tag === "Empty" || phase._tag === "Closing" || phase._tag === "Acquiring") &&
          aimsAtAcquire
        ) {
          return asDemand();
        }
        // Jobs run in the order their requests were issued, so every request issued before this
        // refresh has stepped by now: one still waiting on the next acquire, or a retry's, is the
        // cell's demand. With none, the params land at once and the next acquire fetches with them;
        // with some, the refresh is a call in the lane behind them, so they see the params they
        // were issued under.
        if ((phase._tag === "Empty" || phase._tag === "Closing") && demandOf(shared.cell) === 0) {
          shared.params = target;
          return asDemand();
        }
        // A Failed node fetches again when it is handed other params: they may be the ones
        // that work. It restarts what a retry would, so one that failed with
        // `DependencyFailed` restarts the failed dependency, whose cascade returns it to
        // `Idle`, where this refresh's demand acquires it. The same params answer its failure.
        // The params are set before the retries, since a retry of the node itself acquires with
        // them at once, and again after, since a cascade that brings it to rest forgets them.
        if (phase._tag === "Failed" && aimed !== undefined && aimed.text !== shared.params.text) {
          shared.params = aimed;
          const targets = shared.options.retryTargets?.();
          if (targets === undefined) {
            jobs.apply({ _tag: "Retry", waiter: newId(shared) }, commits);
          } else {
            for (const target of targets) {
              target.applyRetry(commits);
            }
          }
          shared.params = aimed;
          return asDemand();
        }
      }
      const placed = addCall(
        shared,
        { resume, parent },
        "refresh",
        refreshName,
        target,
        "latest",
        false,
        incarnation
      );
      caller = placed.call.id;
      return placed;
    };
    jobs.postBuilt(refreshName, build);
    return Effect.sync(() => {
      left = true;
      if (waiter !== undefined) {
        shared.waiting?.delete(waiter);
      }
      if (caller !== undefined) {
        leaveCall(shared, jobs, caller);
      }
    });
  };

/**
 * A refresh with `aimed`, params in their canonical form, or with none at the params in flight,
 * pinned to `incarnation` when one is given; a refresh in the lane hangs off `parent`, the span
 * current where the refresh was made. A refresh is decided in its job, from the cell the
 * job meets: it becomes a demand on an acquire, begun or next, already aiming at its params, or on
 * an idle instance no earlier request waits on, and a call in the lane otherwise. It is interrupted as a read or a call is, by
 * whichever it became; one interrupted before its job ran steps nothing. The params were taken
 * when the refresh was called, so a later write to the caller's object changes nothing.
 */
export const refreshRequest =
  <A>(
    shared: InstanceState<A>,
    jobs: Jobs,
    aimed: Canonical | undefined,
    parent: Tracer.AnySpan | undefined,
    incarnation?: number
  ): Request<void> =>
  (resume) => {
    if (shared.options.refresh === undefined) {
      resume(
        Effect.die(new Error("frond: a refresh reached an instance whose node declares none"))
      );
      return undefined;
    }
    return refreshFrom(shared, jobs, aimed, incarnation, parent)(resume);
  };

/** Refreshes as `refreshRequest` describes, hanging off the span current where it runs. */
export const routeRefresh = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  aimed: Canonical | undefined,
  incarnation?: number
): Effect.Effect<void, ReadError> =>
  withCallerSpan((parent) =>
    Effect.callback(refreshRequest(shared, jobs, aimed, parent, incarnation))
  );
