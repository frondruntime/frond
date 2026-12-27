// The app's side of headless devtools: dials a hub over a WebSocket, streams the runtime's events
// to it, and answers its snapshot requests. Nothing attaches by itself: the app calls
// `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, or runs
// `ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, with the hub's url. Devtools is
// for development only, and the name is the guard: there is no no-op build and no check of the
// environment, so a call left in a production build reads as what it is wherever it stands.
//
// The attachment reads `runtime.events` once, for its whole life, into a sliding backlog, so the
// events of a gap between connections wait there and are sent on the next one. With a tap, the
// tap's failure reports and log lines join the same backlog as they arrive, after what the tap
// kept before the attachment was made, and each is sent as it was taken, its `dropped` count the
// gap in the tap's own numbers. Each connection
// says `Hello` first, then sends the backlog's events one at a time and answers each snapshot
// request with the runtime's inspection, encoded. An event's `dropped` count is the gap in `seq`
// since the event sent before it: events the backlog slid out, an event taken but not sent when a
// connection ended, and events the runtime's own queue dropped all show there alike.
//
// A connection ends for any reason, a refused dial, a malformed url or a hub that closed, and the
// attachment dials again after `reconnectDelay`, until it is closed. After a dial that never
// opened the wait doubles, up to 16 times `reconnectDelay`, until a connection opens. No failure
// reaches the app: nothing is thrown, rejected or logged.
//
// With `actions`, the attachment also runs what the hub asks of the node classes the app offered
// (`actions.ts`), each in a fiber of the attachment's own, so a connection that ends interrupts no
// action; its answer is sent on the connection that asked, if it is still open.
//
// Once the runtime stopped its events end, and the attachment stays: it keeps dialing and answers
// each snapshot request with no entries, since a stopped runtime inspects as empty, until closed.
import type { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Duration, Effect, Fiber, Option, Queue, type Scope, Stream } from "effect";
import { Socket } from "effect/socket";
import { type AnyNodeClass, type AnyWorkflow, makeActions } from "./actions";
import { defaultDepthLimit, type Encoded, type EncodeOptions, encode } from "./encoder";
import { encodeAt, encodeSourcesAt, resolvePolicy } from "./policy";
import * as Protocol from "./protocol";
import { connect, markSentThrough, sentThrough, type Tap, type Tapped } from "./tap";
import { makeWriteLog, observeWrites } from "./writes";

/** What an attachment is made with. */
export interface AttachOptions {
  /** The hub's url, always given: `Protocol.defaultAttachUrl` names the default hub's. */
  readonly url: string;
  /** The name the attachment says `Hello` with, so the hub can tell runtimes apart. "frond". */
  readonly name?: string;
  /**
   * The runtime's realm, which a Sorus box in a value is read in. Without it a box crosses as
   * `{ _tag: "EncodedBox" }`.
   */
  readonly realm?: Realm;
  /**
   * How many events wait for a connection before the oldest is dropped: a whole number, at least
   * 1. The default is 1024.
   */
  readonly backlogCapacity?: number;
  /**
   * How long to wait after a connection ends before dialing again. The default is 2 seconds. Each
   * dial in a row that never opened doubles it, up to 16 times, until a connection opens.
   */
  readonly reconnectDelay?: Duration.Input;
  /**
   * The most of the app's values a snapshot answers with, whatever the hub asks: the ceiling every
   * `Hello` carries. `full`, the only policy so far, is the default.
   */
  readonly values?: Protocol.ValuePolicy;
  /** How deep a snapshot's values are walked: a whole number, at least 0. The default is 32. */
  readonly depthLimit?: number;
  /** What a hub sees of the app's Sorus state beyond the nodes' values. It needs `realm` too. */
  readonly sorus?: {
    /**
     * The app's Sorus state a hub may read now, as `read.snapshot` takes it: boxes, collections
     * and `Model.Schema` instances in plain objects and arrays, read untracked in `realm`. Without
     * it, or without `realm`, a hub's read answers that the app declared none.
     */
    readonly shape?: object;
    /**
     * Whether each landed Sorus update of `realm` is sent to the hub's log, with what it changed,
     * before and after. Off by default: it looks through the nodes' values after every update,
     * and its records take room in the same backlog and hub log as events.
     */
    readonly writes?: boolean;
  };
  /**
   * What a hub may act on. `nodes`: the node classes whose instances it may evict, retry, mark
   * stale, refresh, call operations on with input it chooses, and open at a key it chooses.
   * `workflows`: the workflows it may run with input it chooses. An input whose operation or
   * workflow declares a schema is decoded from JSON with it. Without either, every action is
   * refused.
   */
  readonly actions?: {
    readonly nodes?: ReadonlyArray<AnyNodeClass>;
    readonly workflows?: ReadonlyArray<AnyWorkflow>;
  };
  /**
   * The tap the runtime was started with, whose failure reports and log lines the attachment
   * sends beside the events. Without it the hub's log holds events alone.
   */
  readonly tap?: Tap;
}

/** A running attachment. */
export interface Attachment {
  /**
   * Ends the attachment and closes its socket. Resolves once it has ended, never rejects, and may
   * be called again, answering the same promise.
   */
  readonly close: () => Promise<void>;
}

/** The options with every default filled in and checked. */
interface Settings {
  readonly name: string;
  readonly capacity: number;
  readonly delay: Duration.Duration;
  readonly encoding: EncodeOptions;
  readonly tap: Tap | undefined;
  readonly values: Protocol.ValuePolicy;
  readonly nodes: ReadonlyArray<AnyNodeClass>;
  readonly workflows: ReadonlyArray<AnyWorkflow>;
  readonly realm: Realm | undefined;
  readonly shape: object | undefined;
  readonly writes: boolean;
}

/** What waits in the backlog: an event, a report or log line of the tap, or a Sorus update. */
type Outgoing =
  | { readonly _tag: "Event"; readonly event: Frond.RuntimeEvent }
  | { readonly _tag: "Written"; readonly write: Protocol.WriteLine; readonly number: number }
  | Tapped;

const defaultBacklogCapacity = 1024;
const defaultReconnectDelay: Duration.Input = "2 seconds";

// Checks the options as the app wrote them: an option out of range is the app's mistake, so it
// throws a `RangeError` at once rather than leave an attachment that cannot run.
const settingsOf = (options: AttachOptions): Settings => {
  const capacity = options.backlogCapacity ?? defaultBacklogCapacity;
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new RangeError(`backlogCapacity must be a whole number of at least 1, got ${capacity}`);
  }
  const depthLimit = options.depthLimit ?? defaultDepthLimit;
  if (!Number.isInteger(depthLimit) || depthLimit < 0) {
    throw new RangeError(`depthLimit must be a whole number of at least 0, got ${depthLimit}`);
  }
  const delay = Duration.fromInput(options.reconnectDelay ?? defaultReconnectDelay);
  if (Option.isNone(delay)) {
    throw new RangeError("reconnectDelay must be a duration");
  }
  const { realm } = options;
  return {
    name: options.name ?? "frond",
    capacity,
    delay: delay.value,
    encoding: realm === undefined ? { depthLimit } : { depthLimit, realm },
    tap: options.tap,
    values: options.values ?? "full",
    nodes: options.actions?.nodes ?? [],
    workflows: options.actions?.workflows ?? [],
    realm,
    shape: options.sorus?.shape,
    writes: realm !== undefined && options.sorus?.writes === true,
  };
};

const isObject = (encoded: Encoded): encoded is { readonly [key: string]: Encoded } =>
  typeof encoded === "object" && encoded !== null && !Array.isArray(encoded);

// Whether the app declared Sorus state, and that state now, encoded, as `SorusAnswer` carries
// them; a read that throws, as for a shape Sorus cannot read, crosses as what it threw.
const sorusOf = (settings: Settings): { declared: boolean; snapshot: Encoded } => {
  const { realm, shape } = settings;
  if (realm === undefined || shape === undefined) {
    return { declared: false, snapshot: null };
  }
  try {
    const read = Realm.untracked(realm, (reader) => reader.snapshot(shape));
    return { declared: true, snapshot: encodeAt(settings.values, read, settings.encoding) };
  } catch (error) {
    return { declared: true, snapshot: { _tag: "EncodedUnreadable", error: encode(error) } };
  }
};

const attachedWith = (
  runtime: Frond.Runtime,
  url: string,
  settings: Settings
): Effect.Effect<void, never, Socket.WebSocketConstructor | Scope.Scope> =>
  Effect.gen(function* () {
    const backlog = yield* Queue.sliding<Outgoing>(settings.capacity);
    // The `seq` of the event sent last; before the first is sent, the one before the first read.
    let sent: number | undefined;
    const { realm, shape, values, encoding } = settings;
    const writeLog =
      realm !== undefined && settings.writes
        ? { realm, log: makeWriteLog({ runtime, realm, shape, values, encoding }) }
        : undefined;
    // How many updates were taken, and the number of the one sent last.
    let written = 0;
    let writtenSent = 0;
    if (writeLog !== undefined) {
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          observeWrites(writeLog.log, writeLog.realm, (write) => {
            written += 1;
            Queue.offerUnsafe(backlog, { _tag: "Written", write, number: written });
          })
        ),
        (stop) => Effect.sync(stop)
      );
    }
    // Started at once, so the events are read from the moment the attachment is made.
    yield* Effect.forkScoped(
      Stream.runForEach(runtime.events, (event) =>
        Effect.suspend(() => {
          sent ??= event.seq - 1;
          if (event._tag === "AcquireEnded") {
            writeLog?.log.landed(event.node, event.keyText);
          }
          return Queue.offer(backlog, { _tag: "Event", event });
        })
      ),
      { startImmediately: true }
    );
    const { tap } = settings;
    if (tap !== undefined) {
      yield* Effect.acquireRelease(
        Effect.sync(() => connect(tap, (tapped) => Queue.offerUnsafe(backlog, tapped))),
        (disconnect) => Effect.sync(disconnect)
      );
    }
    // The message an outgoing item is sent as, with what was lost since the last of its kind.
    const messageOf = (outgoing: Outgoing): Protocol.AttachMessage => {
      if (outgoing._tag === "Event") {
        const { event } = outgoing;
        return { _tag: "Event", event, dropped: event.seq - (sent ?? event.seq - 1) - 1 };
      }
      if (outgoing._tag === "Written") {
        const { write, number } = outgoing;
        return { _tag: "Written", write, dropped: number - writtenSent - 1 };
      }
      // The tap keeps the count across attachments, as it numbers across them.
      const dropped = tap === undefined ? 0 : outgoing.number - sentThrough(tap) - 1;
      return outgoing._tag === "Reported"
        ? { _tag: "Reported", report: outgoing.report, dropped }
        : { _tag: "Logged", log: outgoing.log, dropped };
    };
    // Counted once sent, so an item taken but not sent when a connection ended counts as lost.
    const markSent = (outgoing: Outgoing): void => {
      if (outgoing._tag === "Event") {
        sent = outgoing.event.seq;
      } else if (outgoing._tag === "Written") {
        writtenSent = outgoing.number;
      } else if (tap !== undefined) {
        markSentThrough(tap, outgoing.number);
      }
    };
    const snapshot = (request: Protocol.SnapshotRequest): ReadonlyArray<Encoded> => {
      const policy = resolvePolicy(request.values ?? values, values);
      if (request.sources !== true) {
        return runtime.inspect().map((entry) => encodeAt(policy, entry, encoding));
      }
      return runtime.inspect().map((entry) => {
        const encoded = encodeAt(policy, entry, encoding);
        // The value is written again with its sources, whose paths start at the value itself.
        return entry.state === "Ready" && isObject(encoded)
          ? {
              ...encoded,
              value: encodeSourcesAt(policy, entry.value, encoding),
            }
          : encoded;
      });
    };
    const actions = makeActions(
      runtime,
      settings.nodes,
      settings.workflows,
      settings.values,
      settings.encoding
    );
    const attachment = yield* Effect.scope;
    // Dials in a row that never opened; a connection that opens sets it back to 0.
    let refusedInARow = 0;

    const connection = Effect.scoped(
      Effect.gen(function* () {
        const socket = yield* Socket.makeWebSocket(url);
        // Waits for the socket to open, and fails when it cannot.
        const pull = yield* Socket.readerString(socket);
        refusedInARow = 0;
        const writer = yield* socket.writer;
        const send = (message: Protocol.AttachMessage) =>
          writer.write(Protocol.encodeFrame(message));
        yield* send({
          _tag: "Hello",
          version: Protocol.version,
          name: settings.name,
          runtimeId: runtime.id,
          values: settings.values,
          actions: actions.offered,
          writes: settings.writes,
          catalog: actions.catalog,
        });
        const forward = Effect.forever(
          Effect.gen(function* () {
            const outgoing = yield* Queue.take(backlog);
            yield* send(messageOf(outgoing));
            markSent(outgoing);
          })
        );
        const answer = Effect.forever(
          Effect.gen(function* () {
            for (const frame of yield* pull) {
              // A frame that does not decode is ignored, so a newer hub's message costs nothing.
              const request = Protocol.decodeHubFrame(frame);
              if (request?._tag === "SnapshotRequest") {
                const { requestId } = request;
                yield* send({ _tag: "SnapshotAnswer", requestId, entries: snapshot(request) });
              } else if (request?._tag === "SorusRequest") {
                const { requestId } = request;
                yield* send({ _tag: "SorusAnswer", requestId, ...sorusOf(settings) });
              } else if (request?._tag === "ActionRequest") {
                const { requestId, action } = request;
                const answered = Effect.flatMap(actions.run(action), (outcome) =>
                  Effect.ignore(send({ _tag: "ActionAnswer", requestId, outcome }))
                );
                yield* Effect.forkIn(answered, attachment);
              }
            }
          })
        );
        // The read fails once the socket closes, which ends the forward too.
        return yield* Effect.raceFirst(forward, answer);
      })
    );
    // Every way a connection ends, a defect included, leads to the next dial. A dial that never
    // opened doubles the wait before the next, up to 16 times `delay`: the browser prints a line
    // for each refused dial, which no script can silence, so dialing less is the only quieter way.
    return yield* Effect.forever(
      Effect.gen(function* () {
        refusedInARow += 1;
        yield* Effect.exit(connection);
        const factor = refusedInARow === 0 ? 1 : 2 ** Math.min(refusedInARow - 1, 4);
        yield* Effect.sleep(Duration.times(settings.delay, factor));
      })
    );
  });

/**
 * The attachment as an Effect: runs until interrupted, and its scope's close ends it. Dies with a
 * `RangeError` when an option is out of range; see `AttachOptions`.
 */
export const ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED = (
  runtime: Frond.Runtime,
  options: AttachOptions
): Effect.Effect<void, never, Socket.WebSocketConstructor | Scope.Scope> =>
  Effect.flatMap(
    Effect.sync(() => settingsOf(options)),
    (settings) => attachedWith(runtime, options.url, settings)
  );

/**
 * Attaches `runtime` to the hub at `options.url` with the global `WebSocket`, until `close`. Throws
 * a `RangeError` when an option is out of range, and nothing after: see the module comment.
 */
export const ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED = (
  runtime: Frond.Runtime,
  options: AttachOptions
): Attachment => {
  const settings = settingsOf(options);
  const fiber = Effect.runFork(
    Effect.provide(
      Effect.scoped(attachedWith(runtime, options.url, settings)),
      Socket.layerWebSocketConstructorGlobal
    )
  );
  let closing: Promise<void> | undefined;
  return {
    close: () => {
      closing ??= Effect.runPromiseExit(Fiber.interrupt(fiber)).then(() => undefined);
      return closing;
    },
  };
};
