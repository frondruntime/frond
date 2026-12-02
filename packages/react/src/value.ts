// How a render turns a node it watches into its value, in two steps, so a render of several nodes
// starts every read before it waits on any. `findValue` answers the value of a `Ready` node or the
// read an `Idle` or `Pending` node waits on, starting it when there is none, and throws what the
// nearest error boundary catches. `waitValue` waits on that read through React's `use`.
import { Frond } from "@frondruntime/core";
import { outcomeOfState } from "@frondruntime/core/adapter";
import { use } from "react";
import {
  answeredReadOf,
  forgetKept,
  type ReadAnswer,
  readAgain,
  readOf,
  throwKept,
  type Watched,
} from "./reads";
import { throwFor } from "./thrownHandle";
import type { WatchedNode } from "./useWatchedNode";

/** What a render found for a node: its value, or the read it waits on. */
export type Found<A> =
  | { readonly _tag: "Value"; readonly watched: Watched; readonly value: A }
  | {
      readonly _tag: "Waiting";
      readonly watched: Watched;
      /** The params a read started again starts with. */
      readonly aimed: unknown;
      readonly read: Promise<ReadAnswer>;
    };

/**
 * The value of a `Ready` node, or the read an `Idle` or `Pending` node waits on. Throws on purpose
 * for the nearest error boundary: a `Failed` node as `Frond.Outcome.getOrThrow` throws its
 * `Failure`, a `Defect` node as it throws that `Defect`, and a kept answer as `throwKept` throws
 * it.
 */
export const findValue = <A, E>({ watched, wanted, state }: WatchedNode<A, E>): Found<A> => {
  switch (state._tag) {
    case "Ready":
      forgetKept(watched);
      return { _tag: "Value", watched, value: state.value };
    case "Failed":
    case "Defect":
      forgetKept(watched);
      // Thrown through the state's own outcome, so `Frond.Report.from` finds its report, and kept
      // beside the handle, so `handleOf` finds the node.
      return throwFor(watched, () => Frond.Outcome.getOrThrow(outcomeOfState(state)));
    case "Idle":
    case "Pending": {
      // A `Pending` node acquires on a read already running, so its render starts none with params.
      const aimed = state._tag === "Idle" ? wanted : undefined;
      const read = readOf(watched, aimed, state._tag === "Pending");
      if (!(read instanceof Promise)) {
        return throwKept(read);
      }
      return { _tag: "Waiting", watched, aimed, read };
    }
  }
};

/**
 * The value `findValue` found, once its read answers: suspends through React's `use` while the
 * read runs. A render that suspended on a read waits on it again when it resumes, as React expects
 * of a component that suspended through `use`, and gets its answer at once.
 */
export const waitValue = <A>(found: Found<A>): A => {
  if (found._tag === "Value") {
    const answered = answeredReadOf(found.watched);
    if (answered !== undefined) {
      use(answered);
    }
    return found.value;
  }
  use(found.read);
  // `use` answers at once only for a promise React already saw answer, and the cache drops a read
  // as it answers: this render holds a read, and a state, from before that answer. It waits on a
  // read started now, whose promise cannot have answered yet.
  const again = readAgain(found.watched, found.aimed);
  if (!(again instanceof Promise)) {
    return throwKept(again);
  }
  use(again);
  throw new Error("a render resumed on a read that had not answered");
};
