// A cell is one state machine. `step` takes the cell and one intent and answers the next cell and
// the orders the interpreter runs. It runs no fibers and opens no transaction; every row of the
// table is named in the file of its concept, so a change names the row it changed:
// demand (`demand.ts`), the lane (`lane.ts`) and the close (`close.ts`).
// P1 is in `lane.ts`; P2 is in `close.ts`.
//
// The job id is the one stamp: a settle whose job is not the phase's job is refused.
import type { InterruptReason } from "../interruption/interruptReason";
import type { Admission } from "./admission";
import { onClosed, onDispose, onEvict, onRetry } from "./close";
import { onDemand, onWithdraw } from "./demand";
import { onAbort, onCall, onSettled } from "./lane";
import type { Waiters } from "./waiters";

export interface Call {
  readonly id: number;
  readonly name: string;
  /**
   * What the call runs: an operation's body, or the node's refresh. Set when the call is made, so
   * the step tells them apart without reading a name.
   */
  readonly kind: "operation" | "refresh";
  /** The canonical text of the input it was made with; a call joins only one with the same text. */
  readonly text: string;
  /**
   * The frozen copy of the input it was made with, which its body runs with: an operation's input,
   * or the params a refresh aims at. The step only carries it.
   */
  readonly input: unknown;
  readonly admission: Admission;
  /**
   * The callers still waiting on it, its placer first. A caller leaves this list in the step that
   * answers it, and only a caller on it is answered, so no caller hears twice.
   */
  readonly callers: ReadonlyArray<number>;
  readonly superseded: boolean;
}

/** What a waiter for the value is told: read it, the acquire's failure, or why it ended. */
export type WaiterAnswer =
  | { readonly _tag: "Read"; readonly incarnation: number }
  | { readonly _tag: "Failure"; readonly failure: unknown }
  | { readonly _tag: "Interrupted"; readonly reason: InterruptReason };

/** What a call's callers are told: its exit, the cell's failure, a refusal, or why it ended. */
export type CallerAnswer =
  | { readonly _tag: "Failure"; readonly failure: unknown }
  | { readonly _tag: "Exit"; readonly exit: unknown }
  | { readonly _tag: "Interrupted"; readonly reason: InterruptReason }
  | { readonly _tag: "Rejected" };

/**
 * A running call whose incarnation ended while its body still ran: the body is being interrupted,
 * and its callers are answered `reason` only when its own `Settled` arrives, once its fiber has
 * exited and its finalizers have run, or when the close it waits under gives up at its limit.
 * Every running call releases, whether callers are still on it or not, so the call ends for the
 * cell at one of those two points, which a `Released` order names, and at no later settle.
 */
export interface Releasing {
  /** The job the body runs as, whose `Settled` answers the callers. */
  readonly job: number;
  readonly callers: ReadonlyArray<number>;
  readonly reason: InterruptReason;
  /** The close the body is interrupted under, whose `Closed` answers the callers at the latest. */
  readonly close: number;
}

export type Waiting = {
  readonly waiters: Waiters;
  readonly inbox: ReadonlyArray<Call>;
};

export type Phase =
  | { readonly _tag: "Empty" }
  | ({ readonly _tag: "Acquiring"; readonly job: number } & Waiting)
  | { readonly _tag: "Ready"; readonly value: unknown }
  | {
      readonly _tag: "Running";
      readonly value: unknown;
      readonly job: number;
      readonly call: Call;
      readonly inbox: ReadonlyArray<Call>;
    }
  | {
      readonly _tag: "Failed";
      readonly failure: unknown;
      /** The failed attempt's scope closes as this job; the failure stands meanwhile. */
      readonly closing?: number;
    }
  | ({
      readonly _tag: "Closing";
      readonly job: number;
      readonly releasing?: Releasing;
    } & Waiting)
  | { readonly _tag: "Disposed"; readonly releasing?: Releasing };

export interface Cell {
  readonly phase: Phase;
  readonly incarnation: number;
  readonly jobs: number;
}

/**
 * How an acquire or a call's job ended. An acquire's `value` is the result it commits; a call's
 * settle commits nothing, since a result is fixed once acquired and changes only in its own boxes.
 * A close ends with `Closed`, which carries nothing to commit.
 */
export type Exit =
  | { readonly _tag: "Success"; readonly value: unknown; readonly exit: unknown }
  | { readonly _tag: "Failure"; readonly failure: unknown; readonly exit: unknown }
  | { readonly _tag: "Interrupted"; readonly exit: unknown };

export type Intent =
  | { readonly _tag: "Demand"; readonly waiter: number }
  | { readonly _tag: "Withdraw"; readonly waiter: number }
  | {
      readonly _tag: "Call";
      readonly call: Call;
      /** A dependent's call is pinned to the incarnation its view was built over. */
      readonly incarnation?: number;
    }
  | { readonly _tag: "Abort"; readonly caller: number }
  | {
      readonly _tag: "Evict";
      readonly reason: InterruptReason;
      /** A cascade's evict is stamped with the dependent incarnation it ends. */
      readonly incarnation?: number;
    }
  | { readonly _tag: "Retry" }
  | { readonly _tag: "Dispose" }
  | { readonly _tag: "Settled"; readonly job: number; readonly exit: Exit }
  | { readonly _tag: "Closed"; readonly job: number };

export type Order =
  | { readonly _tag: "Acquire"; readonly job: number }
  | { readonly _tag: "Run"; readonly job: number; readonly call: Call }
  | { readonly _tag: "Interrupt"; readonly job: number }
  | { readonly _tag: "Close"; readonly job: number }
  | { readonly _tag: "AnswerWaiter"; readonly to: number; readonly answer: WaiterAnswer }
  | { readonly _tag: "AnswerCaller"; readonly to: number; readonly answer: CallerAnswer }
  | { readonly _tag: "Cascade" }
  | { readonly _tag: "Committed" }
  | { readonly _tag: "Ended"; readonly reason: InterruptReason }
  /** The releasing call on `job` is no longer the cell's: what it holds back is dropped. */
  | { readonly _tag: "Released"; readonly job: number };

export const emptyCell: Cell = {
  phase: { _tag: "Empty" },
  incarnation: 0,
  jobs: 0,
};

/** The orders one step collects, in the order the interpreter runs them. */
export type Orders = Array<Order>;

/** One intent's transition: the cell it leaves, with its orders pushed onto `orders`. */
export type Handler<K extends Intent["_tag"]> = (
  cell: Cell,
  intent: Extract<Intent, { readonly _tag: K }>,
  orders: Orders
) => Cell;

// Every intent has exactly one transition, so adding an intent fails to compile until it has one.
const transitions: { readonly [K in Intent["_tag"]]: Handler<K> } = {
  Demand: onDemand,
  Withdraw: onWithdraw,
  Call: onCall,
  Abort: onAbort,
  Settled: onSettled,
  Closed: onClosed,
  Evict: onEvict,
  Retry: onRetry,
  Dispose: onDispose,
};

// The tag is its own type parameter, so the map's entry and the intent are read at the same `K`.
const transition = <K extends Intent["_tag"]>(
  tag: K,
  cell: Cell,
  intent: Extract<Intent, { readonly _tag: K }>,
  orders: Orders
): Cell => transitions[tag](cell, intent, orders);

export const step = (cell: Cell, intent: Intent): readonly [Cell, ReadonlyArray<Order>] => {
  const orders: Orders = [];
  const next = transition(intent._tag, cell, intent, orders);
  return [next, orders];
};
