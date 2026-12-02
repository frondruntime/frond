// What a reader or a caller posts: a read's demand and an operation's call, each posted with the
// cleanup that withdraws it if the reader or caller is interrupted before its answer.
import { Effect } from "effect";
import type { Canonical } from "../key";
import type { NodeBase } from "../nodeBase";
import type { Linked, ReadError } from "./answer";
import { type Link, linkDependent } from "./incarnation";
import {
  abortCaller,
  addCall,
  addWaiter,
  destroyed,
  type InstanceState,
  withdrawWaiter,
} from "./instanceState";
import type { Jobs } from "./job";
import { withCallerSpan } from "./spans";
import { noticeStale } from "./validity";

const unknownOperation = (name: string): Error =>
  new Error(`frond: a call named the operation ${name}, which its node does not declare`);

// The demand is posted and its withdraw installed in one step, so a reader interrupted at any
// point after its `Demand` still withdraws it. An answered reader has left, so it withdraws
// nothing.
// A linked read records its link in the demand's job, so a cascade that job's successors carry
// reaches the dependent. A demand whose job meets the instance destroyed steps nothing and goes
// on to the key's next instance, linked the same way, resumed as the job's output so the reader
// never runs on its stack; one withdrawn first goes nowhere.
// A read notices a stale value, and starts the refresh it owes once its job has run.
/**
 * Reads the value once the instance is `Ready`, and the incarnation that held it; a read with a
 * `link` links the dependent incarnation in the read's demand job.
 */
export const demand = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  link?: Link
): Effect.Effect<Linked<NodeBase<A>>, ReadError> =>
  Effect.callback<Linked<NodeBase<A>>, ReadError>((resume) => {
    const { onward } = shared;
    const waiter = addWaiter(shared, resume);
    let going: Effect.Effect<Linked<NodeBase<A>>, ReadError> | undefined;
    let starting: (() => void) | undefined;
    jobs.postBuilt(
      "Demand",
      () => {
        if (onward !== undefined && destroyed(shared)) {
          if (shared.waiting?.delete(waiter) === true) {
            going = onward.read(link);
          }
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
        if (going !== undefined) {
          resume(going);
        }
      }
    );
    return Effect.sync(() => withdrawWaiter(shared, jobs, waiter));
  });

// A call is placed and its abort installed in one step, as a read's demand is. The caller's span
// is read on its own fiber, the one place it is current.
/**
 * Calls the operation `name` with `input` in its canonical form, pinned to `incarnation` when one
 * is given.
 */
export const place = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  name: string,
  taken: Canonical,
  incarnation?: number
): Effect.Effect<unknown, ReadError> =>
  withCallerSpan((parent) =>
    Effect.callback<unknown, ReadError>((resume) => {
      const { onward } = shared;
      const operation = shared.operations.get(name);
      if (operation === undefined) {
        resume(Effect.die(unknownOperation(name)));
        return;
      }
      const placed = addCall(
        shared,
        { resume, parent },
        name,
        taken,
        operation.admission,
        incarnation
      );
      // An unpinned call whose job meets the instance destroyed goes on as a demand does.
      let going: Effect.Effect<unknown, ReadError> | undefined;
      jobs.postBuilt(
        "Call",
        () => {
          if (onward !== undefined && incarnation === undefined && destroyed(shared)) {
            if (shared.calling?.delete(placed.call.id) === true) {
              going = onward.call(name, taken);
            }
            return undefined;
          }
          return placed;
        },
        () => {
          if (going !== undefined) {
            resume(going);
          }
        }
      );
      return Effect.sync(() => abortCaller(shared, jobs, placed.call.id));
    })
  );
