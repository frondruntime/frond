// The renderer contract: what Frond needs from a renderer and from the engine under it, each need
// with the Frond guarantee that rests on it. Canonical concurrent React is the reference, so a
// clause asks only what React gives and what Frond's adapter or its documented use relies on;
// nothing here restates React's own behavior for its own sake.
//
// R4 to R6 are worded for how sorus-react subscribes, read from its source at 0.2.1: every hook
// returns what `useSyncExternalStore` returns, with the render's own capture as `getSnapshot`,
// and `useValues` adopts a committed render's capture in a layout effect, which runs before the
// subscription's passive one. A render the renderer throws away is never adopted.

export type ClauseId =
  | "R1"
  | "R2"
  | "R3"
  | "R4"
  | "R5"
  | "R6"
  | "R7"
  | "R8"
  | "R9"
  | "R10"
  | "R11"
  | "R12"
  | "R13"
  | "E1"
  | "E2"
  | "E3";

export interface Clause {
  readonly id: ClauseId;
  /** What Frond needs the renderer, or the engine, to do. */
  readonly need: string;
  /** The Frond guarantee that rests on it. */
  readonly guarantee: string;
  /** What an app on a renderer that breaks it sees. */
  readonly symptom: string;
  /** Whether React promises it in its documentation, or only by convention. */
  readonly basis: "documented" | "convention" | "tolerance" | "standard";
}

export const contract: ReadonlyArray<Clause> = [
  {
    id: "R1",
    need:
      "Suspend a component that calls `use` on a pending promise, and render it without suspending " +
      'when the promise already carries `status: "fulfilled"` and a `value`',
    guarantee: "Reads wait for a ready value",
    symptom: "A fallback that flashes over a ready node, or never clears",
    basis: "convention",
  },
  {
    id: "R2",
    need: "Render a suspended component again once its promise settles, whatever else happened meanwhile",
    guarantee: "Reads wait for a ready value; an evict while mounted shows the next incarnation",
    symptom: "A screen stuck on its fallback while the node is Ready",
    basis: "documented",
  },
  {
    id: "R3",
    need:
      "Run effects only for a render it committed, after the commit, and keep a mounted " +
      "component's refs across renders",
    guarantee: "A mount is a read; params change only through a refresh, once per change",
    symptom: "A stale value that never refreshes, or a refresh fired for a render nobody saw",
    basis: "documented",
  },
  {
    id: "R4",
    need:
      "`useSyncExternalStore`: commit only a snapshot that equals the store at commit, so a store " +
      "write between a render and its commit is rendered again before anything shows, and every " +
      "component reading the store shows the same snapshot in one commit",
    guarantee:
      "Changes appear whole; stale work does not land; a handle's state, busy and landedAt agree",
    symptom:
      "Two components showing different values of one node, or busy false beside a pending state",
    basis: "documented",
  },
  {
    id: "R5",
    need:
      "`useSyncExternalStore`: call `subscribe` for a committed render, and render again when the " +
      "listener fires after a store write; run a committed render's layout effects before its " +
      "passive ones",
    guarantee: "The view settles to the handle",
    symptom: "A screen showing the old value until something else renders it",
    basis: "documented",
  },
  {
    id: "R6",
    need:
      "`useSyncExternalStore`: call the unsubscribe `subscribe` returned when the component " +
      "unmounts, or when it subscribes again",
    guarantee: "Stop cleans up; a Ready node with no readers stays Ready and costs nothing more",
    symptom: "Watchers and memory that grow with navigation",
    basis: "documented",
  },
  {
    id: "R7",
    need: "Hand the nearest error boundary the same object a render threw",
    guarantee:
      "A failure stands until a retry: `handleOf(error)` and `Frond.Report.from(error)` find the " +
      "node and its report",
    symptom: "A fallback that cannot retry, and failures with no report",
    basis: "convention",
  },
  {
    id: "R8",
    need: "Render a boundary's children afresh after the boundary resets",
    guarantee: "A retry recovers the tree",
    symptom: "A recovered node behind a fallback that never leaves",
    basis: "documented",
  },
  {
    id: "R9",
    need:
      "Deliver a context value to its consumers and render them again when it changes; offer " +
      "`useEffectEvent`",
    guarantee:
      "The provider names the runtime; a host that replaces a runtime gets a tree that reads the new one",
    symptom: "Hooks reading a stopped runtime after a hot reload",
    basis: "documented",
  },
  {
    id: "R10",
    need: "Keep committed content shown when an update inside a transition, or a deferred value, suspends",
    guarantee:
      "A key or params changed in a transition keeps the value shown until the new one is ready",
    symptom: "The whole screen dropping to a fallback on every key change",
    basis: "documented",
  },
  {
    id: "R11",
    need:
      "Render a hidden `Activity` subtree ahead of showing it, keep its state, and run no effects " +
      "while it is hidden",
    guarantee: "A hidden pre-render starts the read, so the node is warm when shown",
    symptom: "A cold acquire on every reveal, or refreshes fired by hidden screens",
    basis: "documented",
  },
  {
    id: "R12",
    need: "Await the async function given to `useActionState`, an action, or `useOptimistic`",
    guarantee: "An operation called through `Frond.runEffect` from an action shows its outcome",
    symptom: "An action that settles before its operation does",
    basis: "documented",
  },
  {
    id: "R13",
    need:
      "Nothing. The renderer may render a component any number of times, discard renders, and " +
      "double effects in development",
    guarantee: "One acquire per incarnation, kept by the read Frond holds outside the renderer",
    symptom: "Not applicable: Frond holds this on every renderer",
    basis: "tolerance",
  },
  {
    id: "E1",
    need: "Engine: microtasks, and a later-task wake through `setImmediate` or `setTimeout`",
    guarantee: "Each job runs in a later task of the caller's dispatcher",
    symptom: "Jobs that never run, or run inside a render",
    basis: "standard",
  },
  {
    id: "E2",
    need: "Engine: `WeakMap` and weak references that the collector honors",
    guarantee: "A key nobody holds a handle to costs nothing",
    symptom: "Memory that grows with every key ever named",
    basis: "standard",
  },
  {
    id: "E3",
    need: "Engine: a wall clock that keeps moving across a background and resume",
    guarantee: "Timeouts and staleAfter count by the clock",
    symptom: "Values that never go stale after a resume, or timeouts that fire late",
    basis: "standard",
  },
];
