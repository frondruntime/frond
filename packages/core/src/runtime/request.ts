// What a reader or a caller posts: a read's demand and an operation's call, each posted with the
// cleanup that runs if the reader or caller is interrupted before its answer, and how a request
// reaches the instance it names.
import { Effect, type Tracer } from "effect";
import type { Canonical } from "../key";
import type { NodeBase } from "../nodeBase";
import type { Linked, ReadError } from "./answer";
import { type Link, linkDependent } from "./incarnation";
import type { Instance } from "./instance";
import { addCall, addWaiter, type InstanceState, leaveCall } from "./instanceState";
import type { Jobs } from "./job";
import { noticeStale } from "./validity";

/**
 * A request as it is issued: handed how its answer resumes the reader or caller, it registers on
 * its instance and posts its job in one synchronous step, and answers the cleanup that runs if the
 * reader or caller leaves before its answer.
 */
export type Request<X> = (
  resume: (answer: Effect.Effect<X, ReadError>) => void
) => Effect.Effect<void> | undefined;

/**
 * Issues the request `request` makes on the instance `resolve` answers, or answers `none` when it
 * answers none. The instance is resolved in the step that registers the request, so no job runs
 * between them.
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

// The message names the node and the operation only: the input may carry what a report must not.
const refusedInput = (node: string | undefined, name: string): Error =>
  new Error(`frond: ${node ?? "a node"}.${name} was called with an input its schema refuses`);

// The demand is posted and its cleanup installed in one step. A reader that leaves before its
// demand's job runs starts nothing; one that leaves later is not answered, and the acquire it
// started runs to its end, since the node owns it.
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
    let left = false;
    let starting: (() => void) | undefined;
    jobs.postBuilt(
      "Demand",
      (commits) => {
        if (left) {
          return undefined;
        }
        // A link leaves the dependents once its incarnation has ended and closed, so a demand
        // adds its own and walks none of the others.
        if (link !== undefined) {
          linkDependent(shared, link);
        }
        starting = noticeStale(shared, jobs, commits);
        return { _tag: "Demand", waiter };
      },
      () => {
        starting?.();
      }
    );
    return Effect.sync(() => {
      left = true;
      shared.waiting?.delete(waiter);
    });
  };

// A call is placed and its abort installed in one step, as a read's demand is. Every caller's leave
// reaches the kernel: a call whose caller left before its job ran arrives marked so, and the kernel
// lets it only join the running call, so a caller that leaves before its job runs starts nothing;
// one that leaves later leaves the call, which ends once its last caller has left. A reader's leave
// never reaches the kernel: a demand whose reader left before its job ran is dropped here.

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
    // The input is checked before it is placed, so a refused call takes no turn and runs no body.
    if (operation.accepts !== undefined && !operation.accepts(taken.value)) {
      resume(Effect.die(refusedInput(shared.options.name, name)));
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
    let left = false;
    jobs.postBuilt("Call", () => (left ? { ...placed, left: true } : placed));
    return Effect.sync(() => {
      left = true;
      leaveCall(shared, jobs, placed.call.id);
    });
  };
