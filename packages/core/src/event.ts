// The runtime's events: a trace of the work it starts and ends, read as `runtime.events` or handed
// to the sinks a runtime is started with. Each piece of work has a start and one end: an acquire, a
// call's body, a live run, a close, and a workflow's run. An incarnation's end is an event of its
// own, and so is each change of a value's validity. Each end says how the fiber that ran the work exited, keeping a defect apart from a declared
// failure.
//
// An event carries ids, the names the code declared, and the key text of the instance's key:
// no params, no input, no channel value, no failure and no defect message. A node is told apart by
// its declared name and its key text, or a runtime-local ordinal, and its work by the
// incarnation and the job the kernel numbered it with. An end is the exit of the fiber that ran the work, so it is emitted
// even when the kernel refuses that work's settle, and it may arrive before the state the settle
// commits.
import type { Effect } from "effect";
import type { InterruptReason } from "./interruption/interruptReason";
import type { ValidityCause, ValidityState } from "./validity";

/**
 * How a piece of work ended: `Success`; `Failure`, with a failure the work declared; `Defect`,
 * when it died; or `Interrupted`, when it ended by an interruption alone. A close ends as `Defect`
 * when a finalizer it ran died, and as `Success` otherwise.
 */
export type WorkEnd = "Success" | "Failure" | "Defect" | "Interrupted";

/** What every event carries, a node's and a workflow's alike. */
export interface Stamp {
  /**
   * The event's place in its runtime: 1 for the first, then one more for each event emitted. A
   * subscriber that sees a gap lost the events in it, dropped by its full queue.
   */
  readonly seq: number;
  /** When the event was emitted, in epoch milliseconds, read from the runtime's Effect `Clock`. */
  readonly at: number;
}

/** What every event of a node's work carries. */
export interface EventBase extends Stamp {
  /** The node's declared name. */
  readonly node: string;
  /** The instance's ordinal in its runtime: 1 for the first instance made, and so on. */
  readonly instance: number;
  /**
   * The text that names the instance among its class's: the canonical form of its key; `""` for
   * a singleton.
   */
  readonly keyText: string;
  /** The instance's incarnation the work belongs to, counted from 1. */
  readonly incarnation: number;
}

/** One event of the runtime; see the module comment. */
export type RuntimeEvent =
  | (EventBase & { readonly _tag: "AcquireStarted"; readonly job: number })
  | (EventBase & { readonly _tag: "AcquireEnded"; readonly job: number; readonly end: WorkEnd })
  /** A call's body started: an operation, or the refresh, by its declared name. */
  | (EventBase & { readonly _tag: "CallStarted"; readonly job: number; readonly call: string })
  /**
   * The call's body ended, with the declared name its start carried. One that succeeded holding
   * staged writes or a validity word ends as its call lands, after the `ValidityChanged` its word
   * made.
   */
  | (EventBase & {
      readonly _tag: "CallEnded";
      readonly job: number;
      readonly call: string;
      readonly end: WorkEnd;
    })
  /**
   * A run of the live body started. `run` counts the incarnation's runs from 1: a run that
   * replaces another starts before the one it replaces ends.
   */
  | (EventBase & { readonly _tag: "LiveStarted"; readonly run: number })
  | (EventBase & { readonly _tag: "LiveEnded"; readonly run: number; readonly end: WorkEnd })
  | (EventBase & { readonly _tag: "CloseStarted"; readonly job: number })
  | (EventBase & { readonly _tag: "CloseEnded"; readonly job: number; readonly end: WorkEnd })
  /**
   * The value the incarnation holds changed validity: `Stale` by `invalidate` or once `staleAfter`
   * passed, noticed by a read; `Current` by a refresh landing or an operation's `confirm`. Each
   * incarnation's value lands `Current`, with no event; a mark that moves nothing has none.
   */
  | (EventBase & {
      readonly _tag: "ValidityChanged";
      readonly validity: ValidityState["_tag"];
      readonly by: ValidityCause;
    })
  /**
   * The incarnation ended, for `reason`; its close may still be running.
   */
  | (EventBase & { readonly _tag: "IncarnationEnded"; readonly reason: InterruptReason })
  /**
   * A workflow's run started its program, once the runs before it ended. `run` counts the
   * runtime's runs from 1; a caller that joined a run adds no event.
   */
  | (Stamp & { readonly _tag: "WorkflowStarted"; readonly workflow: string; readonly run: number })
  /** The run ended: `end` is how its program ended, and `recover` how its recover did. */
  | (Stamp & {
      readonly _tag: "WorkflowEnded";
      readonly workflow: string;
      readonly run: number;
      readonly end: WorkEnd;
      readonly recover: RecoverEnd;
    });

/**
 * How a run's `recover` ended: `NotRun` when the program succeeded, was interrupted, or met the
 * runtime's stop, or else as a piece of work ends.
 */
export type RecoverEnd = "NotRun" | WorkEnd;

/**
 * A reader of the runtime's events, started with the runtime and reading its own sliding queue
 * from the first event. It receives one event at a time, in order. A `receive` that fails, dies
 * or throws loses that event alone: the sink reads on, and the runtime never sees the failure.
 * Delivery at stop is best effort: once its queue has ended, stop interrupts the sink's fiber,
 * even in a `receive`, and never waits on it, so events still buffered then are lost. A sink that
 * must keep every event does no slow work in `receive`: it hands the event to a buffer the app owns
 * and flushes that buffer after `stop` returns.
 */
export interface Sink {
  /** The sink's name, for tools and messages. */
  readonly name: string;
  /**
   * How many events the sink's queue holds before it drops its oldest: a whole number, at least
   * 1. The default is 1024.
   */
  readonly capacity?: number;
  readonly receive: (event: RuntimeEvent) => Effect.Effect<void, unknown>;
}
