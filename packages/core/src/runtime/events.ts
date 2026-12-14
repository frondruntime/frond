// The events of one runtime, carried on a channel of their own: the same sliding queue for each
// subscriber, registered when `runtime.events` runs or when a sink attaches, and the same stop.
//
// An emit site asks its trace first: with no subscriber and no sink, that is one lookup, and no
// event is built. An emitted event takes the next `seq` and the runtime clock's time, and is
// offered straight into each queue, so nothing waits on a job's outputs; the offer schedules the
// waiting consumer on the queue's dispatcher, so no consumer runs on the job's stack, and each one
// reads after the job that emitted returns, its writes to the realm committed.
//
// Ending a queue does not end a `receive` under way, so stop also interrupts each sink's fiber,
// after the queues end and without awaiting it: stop waits on no sink. Events a sink has not read
// by then are lost.
import { type Clock, type Context, Effect, type Fiber, Stream } from "effect";
import { type Channel, define } from "../channel";
import type { EventBase, RecoverEnd, RuntimeEvent, Sink, Stamp, WorkEnd } from "../event";
import type { InterruptReason } from "../interruption/interruptReason";
import type { Report, Reporter } from "../report";
import type { ValidityCause, ValidityState } from "../validity";
import { makeChannels } from "./channels";

/** What an instance's emit sites call: each emits only while someone reads the events. */
export interface Trace {
  /** Whether an event emitted now reaches anyone. */
  readonly observed: () => boolean;
  readonly acquireStarted: (incarnation: number, job: number) => void;
  readonly acquireEnded: (incarnation: number, job: number, end: WorkEnd) => void;
  readonly callStarted: (incarnation: number, job: number, call: string) => void;
  readonly callEnded: (incarnation: number, job: number, call: string, end: WorkEnd) => void;
  readonly liveStarted: (incarnation: number, run: number) => void;
  readonly liveEnded: (incarnation: number, run: number, end: WorkEnd) => void;
  readonly closeStarted: (incarnation: number, job: number) => void;
  readonly closeEnded: (incarnation: number, job: number, end: WorkEnd) => void;
  readonly incarnationEnded: (incarnation: number, reason: InterruptReason) => void;
  readonly validityChanged: (
    incarnation: number,
    validity: ValidityState["_tag"],
    by: ValidityCause
  ) => void;
}

/** What the runtime's workflow runs call: each emits only while someone reads the events. */
export interface WorkflowTrace {
  readonly started: (workflow: string, run: number) => void;
  readonly ended: (workflow: string, run: number, end: WorkEnd, recover: RecoverEnd) => void;
}

// Where an event happened, for a node's work, and what one tag adds to its stamp.
type Located = Pick<EventBase, "node" | "instance" | "keyText" | "incarnation">;
type Detail = RuntimeEvent extends infer Event
  ? Event extends RuntimeEvent
    ? Omit<Event, keyof Stamp>
    : never
  : never;

const ignore = (): void => undefined;

/** The trace of an instance no runtime reads: it emits nothing. */
export const silentTrace: Trace = {
  observed: () => false,
  acquireStarted: ignore,
  acquireEnded: ignore,
  callStarted: ignore,
  callEnded: ignore,
  liveStarted: ignore,
  liveEnded: ignore,
  closeStarted: ignore,
  closeEnded: ignore,
  incarnationEnded: ignore,
  validityChanged: ignore,
};

/** One runtime's events; see the module comment. */
export interface Events {
  /** The events from the moment the stream runs, until the runtime stops or the run ends. */
  readonly stream: Stream.Stream<RuntimeEvent>;
  /** Starts `sink` reading from the next event, in a fiber of its own. */
  readonly attach: (sink: Sink) => void;
  /** Starts `reporter` reading from the next delivered report, in a fiber of its own. */
  readonly attachReporter: (reporter: Reporter) => void;
  /**
   * Hands a `report`-class report to every reporter's queue, and an `expected` one to the queues
   * of the reporters that ask for it; a no-op once stopped.
   */
  readonly deliver: (report: Report) => void;
  /** The trace of the `instance`th instance, made of the node named `node`. */
  readonly traceOf: (node: string, instance: number, keyText: string) => Trace;
  /** The trace of the runtime's workflow runs. */
  readonly workflows: WorkflowTrace;
  /**
   * Turns emitting into a no-op, then ends every stream and every sink's queue, then interrupts
   * every sink's fiber without awaiting it.
   */
  readonly stop: () => void;
}

/** Makes the events of a runtime whose fibers run in `context`, stamped by `clock`. */
export const makeEvents = (context: Context.Context<never>, clock: Clock.Clock): Events => {
  const channels = makeChannels(context);
  const channel = define<RuntimeEvent>("frond.events");
  const reports = define<Report>("frond.reports");
  // Every report, `expected` ones too, for a reporter that asks for them; a separate queue, so an
  // expected report never takes a place in a reporter's queue that does not.
  const everyReport = define<Report>("frond.reports.all");
  let seq = 0;
  const sinks: Array<Fiber.Fiber<void>> = [];

  // Takes the next seq and the time at the emit, then hands the event to every queue.
  const emit = (detail: Detail): void => {
    seq += 1;
    channels.publish(channel, { seq, at: clock.currentTimeMillisUnsafe(), ...detail });
  };

  const observed = (): boolean => channels.has(channel);

  // An instance's trace: where its events happened, with methods written once for every instance.
  class InstanceTrace implements Trace {
    readonly #node: string;
    readonly #instance: number;
    readonly #keyText: string;

    constructor(node: string, instance: number, keyText: string) {
      this.#node = node;
      this.#instance = instance;
      this.#keyText = keyText;
    }

    #at(incarnation: number): Located {
      return {
        node: this.#node,
        instance: this.#instance,
        keyText: this.#keyText,
        incarnation,
      };
    }

    observed(): boolean {
      return observed();
    }

    acquireStarted(incarnation: number, job: number): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "AcquireStarted", job });
      }
    }

    acquireEnded(incarnation: number, job: number, end: WorkEnd): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "AcquireEnded", job, end });
      }
    }

    callStarted(incarnation: number, job: number, call: string): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "CallStarted", job, call });
      }
    }

    callEnded(incarnation: number, job: number, call: string, end: WorkEnd): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "CallEnded", job, call, end });
      }
    }

    liveStarted(incarnation: number, run: number): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "LiveStarted", run });
      }
    }

    liveEnded(incarnation: number, run: number, end: WorkEnd): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "LiveEnded", run, end });
      }
    }

    closeStarted(incarnation: number, job: number): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "CloseStarted", job });
      }
    }

    closeEnded(incarnation: number, job: number, end: WorkEnd): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "CloseEnded", job, end });
      }
    }

    incarnationEnded(incarnation: number, reason: InterruptReason): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "IncarnationEnded", reason });
      }
    }

    validityChanged(incarnation: number, validity: ValidityState["_tag"], by: ValidityCause): void {
      if (observed()) {
        emit({ ...this.#at(incarnation), _tag: "ValidityChanged", validity, by });
      }
    }
  }

  const traceOf = (node: string, instance: number, keyText: string): Trace =>
    new InstanceTrace(node, instance, keyText);

  const workflows: WorkflowTrace = {
    started: (workflow, run) => {
      if (observed()) {
        emit({ _tag: "WorkflowStarted", workflow, run });
      }
    },
    ended: (workflow, run, end, recover) => {
      if (observed()) {
        emit({ _tag: "WorkflowEnded", workflow, run, end, recover });
      }
    },
  };

  // The queue attaches now, so its reader reads every value from here on. `receive` is called on
  // the reader itself, so a sink or reporter written as a class reads its own fields.
  const reading = <A>(
    from: Channel<A>,
    reader: {
      readonly capacity?: number;
      readonly receive: (value: A) => Effect.Effect<void, unknown>;
    }
  ): void => {
    const { capacity } = reader;
    const options = capacity === undefined ? undefined : { capacity };
    const stream = channels.subscribeIn(channels.owner())(from, options);
    sinks.push(
      Effect.runForkWith(context)(
        Stream.runForEach(stream, (value) =>
          // A reader's failure, defect or throw is its own: dropped here, the one place, and it
          // reads on. The runtime never reports it and never fails for it.
          Effect.asVoid(Effect.exit(Effect.suspend(() => reader.receive(value))))
        )
      )
    );
  };

  const attach = (sink: Sink): void => reading(channel, sink);

  // A reporter reads its own queue as a sink does, so a slow tracker holds up nothing.
  const attachReporter = (reporter: Reporter): void =>
    reading(reporter.expected === true ? everyReport : reports, reporter);

  const deliver = (report: Report): void => {
    if (report.report === "report") {
      channels.publish(reports, report);
    }
    channels.publish(everyReport, report);
  };

  const stop = (): void => {
    channels.stop();
    // Forked after the fiber that ends the queues, so the ends come first; never awaited.
    Effect.runForkWith(context)(
      Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => {
          for (const sink of sinks) {
            sink.interruptUnsafe();
          }
        })
      )
    );
  };

  return {
    stream: channels.subscribe(channel),
    attach,
    attachReporter,
    deliver,
    traceOf,
    workflows,
    stop,
  };
};
