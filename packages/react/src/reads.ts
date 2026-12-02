// The reads the React hooks wait on, kept beside each handle outside React, so every component,
// every render that StrictMode or a concurrent render discards, and every retry share one read.
// A read runs to an answer even when no render is left to wait on it, and its promise never
// rejects: it answers what the read left for the renders. A read that answers a value, a failure,
// or a defect of the acquire leaves nothing behind, since the state the components watch already
// says what to render. An evict leaves nothing either, so the next render reads again. Any other
// interruption, and a read that itself died, is kept and thrown by the renders that find it.
//
// A kept `Stopped` holds for good: a stopped runtime answers every later read the same way. Any
// other kept answer holds only while the node stays `Idle`. Once a render sees the node in another
// state, the answer is dropped and the next `Idle` reads again.
import { Frond } from "@frondruntime/core";
import { Cause, Effect, Exit, Option } from "effect";
import type { ThrownHandle } from "./thrownHandle";

type InterruptReason = Extract<Frond.ReadError, { readonly _tag: "Interrupted" }>["reason"];

/**
 * A read's answer that the renders throw: an interruption other than an evict, or the defect the
 * read itself died of. `Died` is never a `Defect` state, which the components read from the state.
 */
export type Kept =
  | { readonly _tag: "Interrupted"; readonly reason: InterruptReason }
  | { readonly _tag: "Died"; readonly defect: unknown };

/** The defect a read or a refresh died of, in an object so a defect of `undefined` still shows. */
export interface Died {
  readonly defect: unknown;
}

/** The defect `exit` died of; `undefined` when it succeeded or failed with an error. */
export const diedOf = (exit: Exit.Exit<unknown, unknown>): Died | undefined =>
  Exit.isFailure(exit) && Option.isNone(Cause.findErrorOption(exit.cause))
    ? { defect: Cause.squash(exit.cause) }
    : undefined;

/** What a read answered: the state now says it, the node was evicted, or a kept answer. */
export type ReadAnswer = { readonly _tag: "Settled" } | { readonly _tag: "Evicted" } | Kept;

type Read = { readonly _tag: "Waiting"; readonly promise: Promise<ReadAnswer> } | Kept;

/**
 * A read's promise, marked once it answers with the `status` and `value` React's `use` reads, so a
 * render that waits on it after it answered gets its answer without suspending. React marks it
 * `pending` itself while it waits on it.
 */
type Marked = Promise<ReadAnswer> & { status?: "pending" | "fulfilled"; value?: ReadAnswer };

/**
 * What the hooks read from a handle: its read, its refresh when its node declares one, and what a
 * fallback recovers the node with.
 */
export interface Watched extends ThrownHandle {
  readonly refresh?: (params?: unknown) => Effect.Effect<void, Frond.ReadError>;
}

const reads = new WeakMap<Watched, Read>();

const lastReads = new WeakMap<Watched, Marked>();

const settled: ReadAnswer = { _tag: "Settled" };
/** A read whose node failed or died: the state says so, and a render waiting on several wakes. */
const settledUnready: ReadAnswer = { _tag: "Settled" };
const evicted: ReadAnswer = { _tag: "Evicted" };

const answerOf = (exit: Exit.Exit<unknown, Frond.ReadError>): ReadAnswer => {
  if (Exit.isSuccess(exit)) {
    return settled;
  }
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isNone(error)) {
    return { _tag: "Died", defect: Cause.squash(exit.cause) };
  }
  switch (error.value._tag) {
    case "Failed":
    case "Defect":
      return settledUnready;
    case "Interrupted":
      return error.value.reason === "Evicted"
        ? evicted
        : { _tag: "Interrupted", reason: error.value.reason };
  }
};

/**
 * Starts a read of the handle: its refresh with the params when there are some, which on an
 * `Idle` node acquires with them. The answer replaces only its own `Waiting` entry, so it never
 * overwrites a read started after it.
 */
const startRead = (handle: Watched, params: unknown): Promise<ReadAnswer> => {
  const read =
    params === undefined || handle.refresh === undefined ? handle.read : handle.refresh(params);
  const promise: Marked = Effect.runPromiseExit(read).then((exit) => {
    const answer = answerOf(exit);
    promise.status = "fulfilled";
    promise.value = answer;
    if (reads.get(handle) === waiting) {
      if (answer._tag === "Interrupted" || answer._tag === "Died") {
        reads.set(handle, answer);
      } else {
        reads.delete(handle);
      }
    }
    return answer;
  });
  const waiting: Read = { _tag: "Waiting", promise };
  reads.set(handle, waiting);
  lastReads.set(handle, promise);
  return promise;
};

/**
 * The handle's last read, for a render that found the node `Ready`. A render that suspended on a
 * read waits on it again when it resumes, as React expects of a component that suspended through
 * `use`, and gets its answer at once. The node can turn `Ready` before the read's promise
 * answers, and React marks a promise it waits on `pending` until then; a `Ready` node means the
 * read has settled, so the promise is marked so here, and `use` answers without suspending.
 */
export const answeredReadOf = (handle: Watched): Promise<ReadAnswer> | undefined => {
  const last = lastReads.get(handle);
  if (last === undefined) {
    return undefined;
  }
  if (last.status !== "fulfilled") {
    last.status = "fulfilled";
    last.value = settled;
  }
  return last;
};

/**
 * The read a render of a node in `Idle` or `Pending` waits on, or the answer it throws. A render
 * of an `Idle` node starts a read with `params` when there is none and throws a kept answer. A
 * render of a `Pending` node passes `pending`: the node acquired again after the kept answer, so
 * the answer no longer holds and the render waits on a read of its own, unless it is `Stopped`.
 */
export const readOf = (
  handle: Watched,
  params: unknown,
  pending: boolean
): Promise<ReadAnswer> | Kept => {
  const read = reads.get(handle);
  if (read === undefined) {
    return startRead(handle, params);
  }
  if (read._tag === "Waiting") {
    return read.promise;
  }
  return pending && !isStopped(read) ? startRead(handle, params) : read;
};

/** A promise React's `use` reads as answered once it is marked `fulfilled`. */
type MarkedWait = Promise<void> & { status?: "pending" | "fulfilled"; value?: undefined };

/** A wait on several reads, and the reads it waits on. */
interface Joined {
  readonly reads: ReadonlyArray<Promise<ReadAnswer>>;
  readonly wait: MarkedWait;
}

/** Each wait on several reads, kept beside the first of them. */
const joined = new WeakMap<Promise<ReadAnswer>, Joined>();

const isAnswered = (read: Promise<ReadAnswer>): boolean => (read as Marked).status === "fulfilled";

const sameReads = (
  left: ReadonlyArray<Promise<ReadAnswer>>,
  right: ReadonlyArray<Promise<ReadAnswer>>
): boolean => left.length === right.length && left.every((read, index) => read === right[index]);

/**
 * One promise that answers once every read of `reads` has answered a value, or once any of them
 * answers anything else, the same promise for the same reads in the same order. A render of several
 * nodes waits on it through React's `use` once, so it suspends until the last value lands rather
 * than once for each read as they answer one by one, while a failure, a defect, an evict, or a kept
 * answer wakes it at once to throw or read again. React's replay of that render finds the promise
 * it waited on. Marked answered at once when every read already has. The reads never reject.
 */
export const joinedReadsOf = (reads: ReadonlyArray<Promise<ReadAnswer>>): Promise<void> => {
  const [first] = reads;
  if (first === undefined) {
    throw new Error("joinedReadsOf takes at least one read");
  }
  const held = joined.get(first);
  if (held !== undefined && sameReads(held.reads, reads)) {
    return held.wait;
  }
  const wait: MarkedWait = new Promise<void>((resolve) => {
    let waiting = reads.length;
    for (const read of reads) {
      void read.then((answer) => {
        waiting -= 1;
        if (waiting === 0 || answer !== settled) {
          resolve();
        }
      });
    }
  }).then(() => {
    wait.status = "fulfilled";
  });
  if (reads.every(isAnswered)) {
    wait.status = "fulfilled";
  }
  joined.set(first, { reads: reads.slice(), wait });
  return wait;
};

/** The answer kept for the handle, if any. */
const keptOf = (handle: Watched): Kept | undefined => {
  const read = reads.get(handle);
  return read === undefined || read._tag === "Waiting" ? undefined : read;
};

/**
 * A read of the handle started now, for a render whose read had already answered when it waited
 * on it, or the kept `Stopped` it throws. Its promise has not answered yet.
 */
export const readAgain = (handle: Watched, params: unknown): Promise<ReadAnswer> | Kept => {
  const kept = keptOf(handle);
  return kept !== undefined && isStopped(kept) ? kept : startRead(handle, params);
};

/** Drops a kept answer once a render saw the node leave `Idle`; a kept `Stopped` stays. */
export const forgetKept = (handle: Watched): void => {
  const kept = keptOf(handle);
  if (kept !== undefined && !isStopped(kept)) {
    reads.delete(handle);
  }
};

/** Whether the answer holds for good: the runtime stopped. */
export const isStopped = (kept: Kept): boolean =>
  kept._tag === "Interrupted" && kept.reason === "Stopped";

/** Throws a kept answer for the nearest error boundary, as `Frond.Outcome.getOrThrow` throws it. */
export const throwKept = (kept: Kept): never => {
  if (kept._tag === "Died") {
    throw kept.defect;
  }
  return Frond.Outcome.getOrThrow<never, never>(kept);
};
