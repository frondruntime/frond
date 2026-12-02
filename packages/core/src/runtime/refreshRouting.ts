// Refresh routing: where a refresh goes, and when the params it aims at land.
//
// A refresh is a call named `refresh` that aims at params: the whole params it was handed, or, when
// handed none, those of the newest refresh in flight, else the instance's own. Where it goes is
// decided in its job, from the cell the job meets. An `Idle` instance takes the params at once and
// acquires with them; an acquire already aiming at them is read as it is; anything else is a call
// in the lane under `latest`, whose call text is the params text: it joins a refresh in flight that
// aims at the same params and supersedes one that aims elsewhere. The params a refresh aims at
// become the instance's once its body succeeds while it is still the lane's call, or at once on an
// `Idle` instance, whose acquire fetches with them however it ends; a refresh that fails records
// its failure until the incarnation ends. A `Failed` instance handed other params retries with
// them in the same job, and the refresh waits on that acquire as a read does.
import { Effect, type Tracer } from "effect";
import type { Call, Intent } from "../kernel/cell";
import type { Canonical } from "../key";
import { refreshName } from "../node";
import type { ReadError } from "./answer";
import {
  abortCaller,
  addCall,
  addWaiter,
  destroyed,
  type InstanceState,
  newestRefresh,
  withdrawWaiter,
} from "./instanceState";
import type { Jobs } from "./job";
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
const baseParams = <A>(shared: InstanceState<A>): Canonical => {
  const newest = newestRefresh(shared.cell.phase);
  return newest === undefined ? shared.params : paramsOf(newest);
};

// A refresh made where `parent` was the current span, which a refresh in the lane hangs off.
const refreshFrom = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  aimed: Canonical | undefined,
  incarnation: number | undefined,
  parent: Tracer.AnySpan | undefined
): Effect.Effect<void, ReadError> =>
  Effect.callback<void, ReadError>((resume) => {
    let left = false;
    let waiter: number | undefined;
    let caller: number | undefined;
    const asDemand = (): Intent => {
      waiter = addWaiter(shared, (answer) => resume(Effect.asVoid(answer)));
      return { _tag: "Demand", waiter };
    };
    // An unpinned refresh whose job meets the instance destroyed goes on as a demand does,
    // resumed as the job's output.
    let going: Effect.Effect<void, ReadError> | undefined;
    jobs.postBuilt(
      refreshName,
      (commits) => {
        if (left) {
          return undefined;
        }
        if (shared.onward !== undefined && incarnation === undefined && destroyed(shared)) {
          going = shared.onward.refresh(aimed);
          return undefined;
        }
        const { phase } = shared.cell;
        const target = aimed ?? baseParams(shared);
        if (incarnation === undefined) {
          if (phase._tag === "Empty" || phase._tag === "Closing") {
            shared.params = target;
            return asDemand();
          }
          // A Failed node fetches again when it is handed other params: they may be the ones
          // that work. It restarts what a retry would, so one that failed with
          // `DependencyFailed` restarts the failed dependency, whose cascade returns it to
          // `Idle`. The same params answer its failure.
          if (phase._tag === "Failed" && aimed !== undefined && aimed.text !== shared.params.text) {
            shared.params = aimed;
            const targets = shared.options.retryTargets?.();
            if (targets === undefined) {
              jobs.apply({ _tag: "Retry" }, commits);
            } else {
              for (const target of targets) {
                target.applyRetry(commits);
              }
            }
            // The cascade destroyed it: the key's next instance takes the params.
            if (shared.onward !== undefined && destroyed(shared)) {
              going = shared.onward.refresh(aimed);
              return undefined;
            }
            return asDemand();
          }
          if (
            phase._tag === "Acquiring" &&
            !phase.inbox.some((call) => call.name === refreshName) &&
            target.text === shared.params.text
          ) {
            return asDemand();
          }
        }
        const placed = addCall(
          shared,
          { resume, parent },
          refreshName,
          target,
          "latest",
          incarnation
        );
        caller = placed.call.id;
        return placed;
      },
      () => {
        if (going !== undefined && !left) {
          resume(going);
        }
      }
    );
    return Effect.sync(() => {
      left = true;
      if (waiter !== undefined) {
        withdrawWaiter(shared, jobs, waiter);
      }
      if (caller !== undefined) {
        abortCaller(shared, jobs, caller);
      }
    });
  });

/**
 * Refreshes with `aimed`, params in their canonical form, or with none at the params in flight,
 * pinned to `incarnation` when one is given. A refresh is decided in its job, from the cell the
 * job meets: it becomes a demand on an idle instance, or on an acquire already aiming at its
 * params, and a call in the lane otherwise. It is interrupted as a read or a call is, by
 * whichever it became; one interrupted before its job ran steps nothing. The params were taken
 * when the refresh was called, so a later write to the caller's object changes nothing.
 */
export const routeRefresh = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  aimed: Canonical | undefined,
  incarnation?: number
): Effect.Effect<void, ReadError> => {
  if (shared.options.refresh === undefined) {
    return Effect.die(new Error("frond: a refresh reached an instance whose node declares none"));
  }
  return withCallerSpan((parent) => refreshFrom(shared, jobs, aimed, incarnation, parent));
};
