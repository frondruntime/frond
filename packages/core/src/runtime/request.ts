// What a reader or a caller posts: a read's demand and an operation's call, each posted with the
// cleanup that withdraws it if the reader or caller is interrupted before its answer, and how a
// request reaches the instance it names.
import { Effect, type Tracer } from "effect";
import type { Canonical } from "../key";
import type { NodeBase } from "../nodeBase";
import type { Linked, ReadError } from "./answer";
import { type Link, linkDependent } from "./incarnation";
import type { Instance } from "./instance";
import {
  abortCaller,
  addCall,
  addWaiter,
  type InstanceState,
  withdrawWaiter,
} from "./instanceState";
import type { Jobs } from "./job";
import { noticeStale } from "./validity";

/**
 * A request as it is issued: handed how its answer resumes the reader or caller, it registers on
 * its instance and posts its job in one synchronous step, and answers what withdraws it.
 */
export type Request<X> = (
  resume: (answer: Effect.Effect<X, ReadError>) => void
) => Effect.Effect<void> | undefined;

/**
 * Issues the request `request` makes on the instance `resolve` answers, or answers `none` when it
 * answers none. The instance is resolved in the step that registers the request, so no job runs
 * between them: an instance a request registers on is never one already destroyed, and holds the
 * request from then on.
 */
export const requestOn = <X>(
  resolve: () => Instance<unknown> | undefined,
  request: (instance: Instance<unknown>) => Request<X>,
  none: Effect.Effect<X, ReadError>
): Effect.Effect<X, ReadError> =>
  Effect.callback<X, ReadError>((resume) => {
    const instance = resolve();
    if (instance === undefined) {
      resume(none);
      return undefined;
    }
    return request(instance)(resume);
  });

const unknownOperation = (name: string): Error =>
  new Error(`frond: a call named the operation ${name}, which its node does not declare`);

// Whether a reader or a caller that left before its job meets an instance an evict emptied: its
// job then starts nothing, so it keeps no evicted instance resident.
const leftEvicted = <A>(shared: InstanceState<A>, waiting: boolean): boolean =>
  !waiting && shared.evicted && shared.cell.phase._tag === "Empty";

// The demand is posted and its withdraw installed in one step, so a reader interrupted at any
// point after its `Demand` still withdraws it. An answered reader has left, so it withdraws
// nothing. The demand holds the instance until its job runs.
// A linked read records its link in the demand's job, so a cascade that job's successors carry
// reaches the dependent.
// A read notices a stale value, and starts the refresh it owes once its job has run.
/**
 * Reads the value once the instance is `Ready`, and the incarnation that held it; a read with a
 * `link` links the dependent incarnation in the read's demand job.
 */
export const demand =
  <A>(shared: InstanceState<A>, jobs: Jobs, link?: Link): Request<Linked<NodeBase<A>>> =>
  (resume) => {
    const waiter = addWaiter(shared, resume);
    let starting: (() => void) | undefined;
    jobs.postHeld(
      "Demand",
      () => {
        if (leftEvicted(shared, shared.waiting?.has(waiter) === true)) {
          return undefined;
        }
        // A link leaves the dependents once its incarnation has ended and closed, so a demand
        // adds its own and walks none of the others.
        if (link !== undefined) {
          linkDependent(shared, link);
        }
        starting = noticeStale(shared, jobs);
        return { _tag: "Demand", waiter };
      },
      () => {
        starting?.();
      }
    );
    return Effect.sync(() => withdrawWaiter(shared, jobs, waiter));
  };

// A call is placed and its abort installed in one step, as a read's demand is. An unpinned call
// holds the instance until its job runs, as a read does; a pinned one holds nothing, since its
// incarnation answers it where it is.
/**
 * Calls the operation `name` with `input` in its canonical form, pinned to `incarnation` when one
 * is given; its body's span hangs off `parent`, the span current where the call was made.
 */
export const place =
  <A>(
    shared: InstanceState<A>,
    jobs: Jobs,
    name: string,
    taken: Canonical,
    parent: Tracer.AnySpan | undefined,
    incarnation?: number
  ): Request<unknown> =>
  (resume) => {
    const operation = shared.operations.get(name);
    if (operation === undefined) {
      resume(Effect.die(unknownOperation(name)));
      return undefined;
    }
    const placed = addCall(
      shared,
      { resume, parent },
      "operation",
      name,
      taken,
      operation.admission,
      incarnation
    );
    if (incarnation === undefined) {
      jobs.postHeld("Call", () =>
        leftEvicted(shared, shared.calling?.has(placed.call.id) === true) ? undefined : placed
      );
    } else {
      jobs.post(placed);
    }
    return Effect.sync(() => abortCaller(shared, jobs, placed.call.id));
  };
