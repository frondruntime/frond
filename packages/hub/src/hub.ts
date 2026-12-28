// The hub's state: one entry per runtime that ever said `Hello`, each with its log and its
// connection while it has one. The log is one ring of records in the order they arrived: the
// runtime's events, and the failure reports and log lines its attachment's tap sent, and its Sorus writes, each
// numbered by the hub with its `index`, 1 for the runtime's first record, so a reader can poll
// every kind together. Every change is synchronous bookkeeping on a frame or a
// close, so no lock is needed: the Effects here only wait, for a frame, an answer or a timeout.
//
// A runtime is named by its `Hello`. A name another live connection holds takes the first free
// suffix, `name-2`, `name-3` and so on; a name whose connection ended is free again, and a redial
// under it takes over its entry, ring and all, so an app that reconnects keeps its history.
//
// The state is built from the frames alone: what a connection's frames say, in order, and when it
// closed. An observer the hub is made with sees exactly that, every frame received and sent as
// its text and every close, each with the connection's number and the time, so a recorder can
// write a session to a file and a reader can later build the same state from it. Both change the
// state through the one `apply`: a live connection observes each frame and close and applies it
// right after, with nothing between, and a replay applies the lines a recorder wrote, in order.
import { type Encoded, Protocol } from "@frondruntime/devtools";
import { Clock, Deferred, Duration, Effect, Exit, Schema } from "effect";
import { Socket } from "effect/socket";
import { makeRing, type Ring } from "./ring";

/** The hub has never heard from a runtime of that name. */
export class RuntimeNotFound extends Schema.TaggedError<RuntimeNotFound>()("RuntimeNotFound", {
  message: Schema.String,
}) {}

/** The runtime said `Hello` once, but no connection of it is open now. */
export class RuntimeDetached extends Schema.TaggedError<RuntimeDetached>()("RuntimeDetached", {
  message: Schema.String,
}) {}

/** The runtime is attached and did not answer a snapshot request in time. */
export class AnswerTimedOut extends Schema.TaggedError<AnswerTimedOut>()("AnswerTimedOut", {
  message: Schema.String,
}) {}

/** The app did not act: it offered no node classes, or not this one, or the action does not fit. */
export class ActionRefused extends Schema.TaggedError<ActionRefused>()("ActionRefused", {
  reason: Schema.String,
  message: Schema.String,
}) {}

/** The app declared no Sorus state, or no realm, at attach. */
export class SorusNotDeclared extends Schema.TaggedError<SorusNotDeclared>()("SorusNotDeclared", {
  message: Schema.String,
}) {}

/** The runtime's attachment sent no catalog in its `Hello`: it comes from before catalogs. */
export class CatalogNotSent extends Schema.TaggedError<CatalogNotSent>()("CatalogNotSent", {
  message: Schema.String,
}) {}

/** The runtime's snapshot has no instance of that node and key text. */
export class NodeNotFound extends Schema.TaggedError<NodeNotFound>()("NodeNotFound", {
  message: Schema.String,
}) {}

/** One runtime event as it arrived: the hub reads its `seq` and nothing else of it. */
export type ArrivedEvent = Protocol.Event["event"];

/** One record of a runtime's log, numbered by the hub: an event, a report, a log line or a Sorus write. */
export type LogRecord =
  | { readonly index: number; readonly kind: "event"; readonly event: ArrivedEvent }
  | {
      readonly index: number;
      readonly kind: "report";
      readonly report: Protocol.Reported["report"];
    }
  | { readonly index: number; readonly kind: "log"; readonly log: Protocol.LogLine }
  | { readonly index: number; readonly kind: "write"; readonly write: Protocol.WriteLine };

/**
 * One runtime as `list_runtimes` shows it: the attachment name tools take as `runtime`, and the
 * runtime's own id from its latest `Hello`, the id its spans and failure reports carry.
 */
export interface RuntimeSummary {
  readonly runtime: string;
  readonly runtimeId: string;
  /** The value policy the app answers at most, from its latest `Hello`. */
  readonly values: Protocol.ValuePolicy;
  /** The node classes the app lets the hub act on, from its latest `Hello`. */
  readonly actions: ReadonlyArray<string>;
  /** Whether the app turned its write log on, from its latest `Hello`. */
  readonly writes: boolean;
  readonly attached: boolean;
  readonly fill: number;
  readonly dropped: number;
}

/** A runtime's log as its ring holds it, oldest first, with the ring's counts. */
export interface StoredLog {
  readonly records: ReadonlyArray<LogRecord>;
  readonly fill: number;
  readonly dropped: number;
}

/**
 * One thing that happened on a connection, as the hub's observer sees it: a frame received or
 * sent, as its text, whether it decodes or not, or the connection's close. `connection` counts
 * the hub's connections from 1, and `at` is in epoch milliseconds from the Effect `Clock`. A
 * schema, so a line a recorder wrote decodes back to the value it was written from.
 */
export const Observed = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literals(["Received", "Sent"]),
    connection: Schema.Int,
    at: Schema.Number,
    frame: Schema.String,
  }),
  Schema.Struct({ _tag: Schema.Literal("Closed"), connection: Schema.Int, at: Schema.Number }),
]);

/** One thing that happened on a connection; see the schema. */
export type Observed = typeof Observed.Type;

/** What a hub is made with. */
export interface HubOptions {
  /** How many records each runtime's log keeps. */
  readonly ringSize: number;
  /** How long a snapshot read waits for its answer. */
  readonly answerTimeout: Duration.Duration;
  /**
   * Sees every frame and close, in order, as the hub handles it; see the module comment. A throw
   * is ignored, so an observer cannot break the hub.
   */
  readonly observe?: (observed: Observed) => void;
}

/** How an action ended, and where to read what it did from. */
export interface Acted {
  readonly outcome: Protocol.ActionOutcome;
  readonly afterIndex: number;
}

/** The hub's state and its reads; see the module comment. */
export interface Hub {
  readonly ringSize: number;
  /** Every runtime the hub heard from, in the order it first said `Hello`. */
  readonly runtimes: () => ReadonlyArray<RuntimeSummary>;
  /**
   * The classes and workflows the app offered, each with what it takes, from its latest `Hello`;
   * `undefined` when that `Hello` carried no catalog.
   */
  readonly catalog: (
    runtime: string
  ) => Effect.Effect<Protocol.Catalog | undefined, RuntimeNotFound>;
  /** The records the runtime's log holds. */
  readonly log: (runtime: string) => Effect.Effect<StoredLog, RuntimeNotFound>;
  /**
   * Asks the runtime for its inspection and waits for the answer; with `sources`, each Sorus
   * source in it with what Sorus knows of it.
   */
  readonly snapshot: (
    runtime: string,
    sources?: boolean
  ) => Effect.Effect<ReadonlyArray<Encoded>, RuntimeNotFound | RuntimeDetached | AnswerTimedOut>;
  /** Asks the runtime for its declared Sorus state now and waits for the answer. */
  readonly sorus: (
    runtime: string
  ) => Effect.Effect<
    Encoded,
    RuntimeNotFound | RuntimeDetached | AnswerTimedOut | SorusNotDeclared
  >;
  /**
   * Asks the runtime to act and waits for the outcome, answered with where to read what the
   * action did from: the `index` of the last record the hub held when it asked.
   */
  readonly act: (
    runtime: string,
    action: Protocol.Action
  ) => Effect.Effect<Acted, RuntimeNotFound | RuntimeDetached | AnswerTimedOut>;
  /** Serves one attachment's socket until it closes. */
  readonly serve: (socket: Socket.Socket) => Effect.Effect<void>;
  /**
   * Changes the state by one frame received or one close, as `serve` does right after it observes
   * it; a frame sent changes nothing. A frame on a connection the hub has not seen opens one with
   * no socket, so a request on it answers `RuntimeDetached`.
   */
  readonly apply: (observed: Observed) => void;
}

interface Connection {
  readonly send: (message: Protocol.HubMessage) => Effect.Effect<void, Socket.SocketError>;
  /** The requests waiting on this connection for their answer, by their request id. */
  readonly pending: Map<string, Pending>;
}

type Answer = Protocol.SnapshotAnswer | Protocol.ActionAnswer | Protocol.SorusAnswer;

// A request waiting for its answer, with the kind of answer it asked for: an answer of another
// kind under its id is ignored, so each request reads only the answer it expects.
interface Pending {
  readonly kind: Answer["_tag"];
  readonly answer: Deferred.Deferred<Answer, RuntimeDetached>;
}

// One connection the hub has seen open and not yet close, by its number.
interface Link {
  readonly connection: Connection;
  // The runtime its `Hello` named; none before one.
  runtime: string | undefined;
  // Whether a frame was read that ends the connection: a `Hello` of another version.
  refused: boolean;
}

// What a connection with no socket, one a replay opens, answers to a send: the send failed.
const offline = (): Connection => ({
  send: () =>
    Effect.fail(
      new Socket.SocketError({ reason: new Socket.SocketWriteError({ cause: "replayed" }) })
    ),
  pending: new Map(),
});

interface Entry {
  readonly ring: Ring<LogRecord>;
  // The index of the record added last; 0 before any. It keeps counting across reconnects, so a
  // reader's cursor stays good when another runtime takes the name and numbers its events anew.
  indexed: number;
  actions: ReadonlyArray<string>;
  catalog: Protocol.Catalog | undefined;
  connection: Connection | undefined;
  // A redial may come from another runtime, as after a hot reload, so the latest `Hello` wins.
  runtimeId: string;
  values: Protocol.ValuePolicy;
  writes: boolean;
}

const notFound = (runtime: string) =>
  new RuntimeNotFound({
    message:
      `The hub has not heard from a runtime named "${runtime}". Call list_runtimes for the ` +
      "runtimes it knows, and check that the app attached with this hub's url.",
  });

const detached = (runtime: string) =>
  new RuntimeDetached({
    message:
      `Runtime "${runtime}" is not attached now: its connection ended. read_events and ` +
      "search_log still answer from the log the hub kept; its state can be read once the app " +
      "dials again.",
  });

const timedOut = (runtime: string, timeout: Duration.Duration) =>
  new AnswerTimedOut({
    message:
      `Runtime "${runtime}" is attached but did not answer within ${Duration.format(timeout)}, ` +
      "as an app paused at a breakpoint does not. Resume the app and call again.",
  });

const actionTimedOut = (runtime: string, timeout: Duration.Duration, afterIndex: number) =>
  new AnswerTimedOut({
    message:
      `Runtime "${runtime}" did not answer the action within ${Duration.format(timeout)}. It ` +
      `may still be running: call search_log with afterIndex ${afterIndex} to see what it did.`,
  });

/** Makes an empty hub. */
export const makeHub = (options: HubOptions): Hub => {
  const entries = new Map<string, Entry>();
  const links = new Map<number, Link>();
  let requests = 0;
  let connections = 0;

  const observe = (observed: Observed): void => {
    try {
      options.observe?.(observed);
    } catch {
      // The observer's throw is its own: the hub goes on as if it had returned.
    }
  };

  // The first of `name`, `name-2`, `name-3`, ... that no live connection holds.
  const idFor = (name: string): string => {
    for (let suffix = 1; ; suffix += 1) {
      const id = suffix === 1 ? name : `${name}-${suffix}`;
      if (entries.get(id)?.connection === undefined) {
        return id;
      }
    }
  };

  // Sends the request `ask` makes on the runtime's connection and waits for its answer.
  const request = <Kind extends Answer["_tag"]>(
    runtime: string,
    kind: Kind,
    ask: (requestId: string) => Protocol.HubMessage,
    late: AnswerTimedOut
  ): Effect.Effect<
    Extract<Answer, { readonly _tag: Kind }>,
    RuntimeNotFound | RuntimeDetached | AnswerTimedOut
  > =>
    Effect.gen(function* () {
      const connection = entries.get(runtime)?.connection;
      if (!entries.has(runtime)) {
        return yield* notFound(runtime);
      }
      if (connection === undefined) {
        return yield* detached(runtime);
      }
      requests += 1;
      const requestId = String(requests);
      const answer = yield* Deferred.make<Answer, RuntimeDetached>();
      connection.pending.set(requestId, { kind, answer });
      return yield* connection.send(ask(requestId)).pipe(
        Effect.mapError(() => detached(runtime)),
        Effect.andThen(Deferred.await(answer)),
        // `receive` completes it only with an answer of `kind`.
        Effect.map((each) => each as Extract<Answer, { readonly _tag: Kind }>),
        Effect.timeoutOrElse({ duration: options.answerTimeout, orElse: () => Effect.fail(late) }),
        Effect.ensuring(Effect.sync(() => connection.pending.delete(requestId)))
      );
    });

  const snapshot = (runtime: string, sources = false) =>
    Effect.map(
      request(
        runtime,
        "SnapshotAnswer",
        (requestId) =>
          sources
            ? { _tag: "SnapshotRequest", requestId, sources }
            : { _tag: "SnapshotRequest", requestId },
        timedOut(runtime, options.answerTimeout)
      ),
      (answer) => answer.entries
    );

  const sorus = (runtime: string) =>
    Effect.flatMap(
      request(
        runtime,
        "SorusAnswer",
        (requestId) => ({ _tag: "SorusRequest", requestId }),
        timedOut(runtime, options.answerTimeout)
      ),
      (answer) =>
        answer.declared
          ? Effect.succeed(answer.snapshot)
          : Effect.fail(
              new SorusNotDeclared({
                message:
                  `Runtime "${runtime}" declared no Sorus state at attach. The app passes ` +
                  "`sorus: { shape }` and its `realm` to the attachment; read_node reads the " +
                  "Sorus boxes in a node's value meanwhile.",
              })
            )
    );

  const act = (runtime: string, action: Protocol.Action) =>
    Effect.suspend(() => {
      const entry = entries.get(runtime);
      const afterIndex = entry?.indexed ?? 0;
      return Effect.map(
        request(
          runtime,
          "ActionAnswer",
          (requestId) => ({ _tag: "ActionRequest", requestId, action }),
          actionTimedOut(runtime, options.answerTimeout, afterIndex)
        ),
        (answer): Acted => ({ outcome: answer.outcome, afterIndex })
      );
    });

  const receive = (link: Link, frame: string): void => {
    // A frame that does not decode is ignored, as the attachment ignores one of the hub's.
    const message = Protocol.decodeAttachFrame(frame);
    if (message === undefined) {
      return;
    }
    if (message._tag === "Hello") {
      if (message.version !== Protocol.version) {
        link.refused = true;
      } else if (link.runtime === undefined) {
        const runtime = idFor(message.name);
        link.runtime = runtime;
        const entry = entries.get(runtime);
        if (entry === undefined) {
          entries.set(runtime, {
            ring: makeRing(options.ringSize),
            indexed: 0,
            connection: link.connection,
            runtimeId: message.runtimeId,
            values: message.values,
            actions: message.actions,
            catalog: message.catalog,
            writes: message.writes,
          });
        } else {
          entry.connection = link.connection;
          entry.runtimeId = message.runtimeId;
          entry.values = message.values;
          entry.actions = message.actions;
          entry.catalog = message.catalog;
          entry.writes = message.writes;
        }
      }
      return;
    }
    // Nothing but a `Hello` counts before the runtime is named.
    const entry = link.runtime === undefined ? undefined : entries.get(link.runtime);
    if (entry === undefined) {
      return;
    }
    if (
      message._tag === "SnapshotAnswer" ||
      message._tag === "ActionAnswer" ||
      message._tag === "SorusAnswer"
    ) {
      const waiting = link.connection.pending.get(message.requestId);
      if (waiting !== undefined && waiting.kind === message._tag) {
        Deferred.doneUnsafe(waiting.answer, Exit.succeed(message));
      }
      return;
    }
    entry.indexed += 1;
    const index = entry.indexed;
    entry.ring.push(
      message._tag === "Event"
        ? { index, kind: "event", event: message.event }
        : message._tag === "Reported"
          ? { index, kind: "report", report: message.report }
          : message._tag === "Written"
            ? { index, kind: "write", write: message.write }
            : { index, kind: "log", log: message.log }
    );
    entry.ring.lose(message.dropped);
  };

  const apply = (observed: Observed): void => {
    switch (observed._tag) {
      case "Received": {
        let link = links.get(observed.connection);
        if (link === undefined) {
          link = { connection: offline(), runtime: undefined, refused: false };
          links.set(observed.connection, link);
        }
        // A live connection reads nothing after the frame that refused it.
        if (!link.refused) {
          receive(link, observed.frame);
        }
        return;
      }
      case "Sent":
        return;
      case "Closed": {
        const link = links.get(observed.connection);
        links.delete(observed.connection);
        const runtime = link?.runtime;
        const entry = runtime === undefined ? undefined : entries.get(runtime);
        if (link === undefined || runtime === undefined || entry === undefined) {
          return;
        }
        entry.connection = undefined;
        for (const { answer } of link.connection.pending.values()) {
          Deferred.doneUnsafe(answer, Exit.fail(detached(runtime)));
        }
      }
    }
  };

  // The only way a live connection changes the state: what is observed is applied at once, with
  // no wait between, so the observer sees each change in the order it is made.
  const step = (observed: Observed): void => {
    observe(observed);
    apply(observed);
  };

  const serve = (socket: Socket.Socket): Effect.Effect<void> =>
    Effect.scoped(
      Effect.gen(function* () {
        const pull = yield* Socket.readerString(socket);
        const writer = yield* socket.writer;
        connections += 1;
        const number = connections;
        const link: Link = {
          connection: {
            send: (message) =>
              Effect.gen(function* () {
                const frame = Protocol.encodeFrame(message);
                const at = yield* Clock.currentTimeMillis;
                observe({ _tag: "Sent", connection: number, at, frame });
                yield* writer.write(frame);
              }),
            pending: new Map(),
          },
          runtime: undefined,
          refused: false,
        };
        links.set(number, link);
        yield* Effect.addFinalizer(() =>
          Effect.map(Clock.currentTimeMillis, (at) =>
            step({ _tag: "Closed", connection: number, at })
          )
        );
        while (!link.refused) {
          for (const frame of yield* pull) {
            const at = yield* Clock.currentTimeMillis;
            step({ _tag: "Received", connection: number, at, frame });
            if (link.refused) {
              break;
            }
          }
        }
        // 1002 is the WebSocket close code for a protocol error.
        yield* writer.write(
          new Socket.CloseEvent(1002, `protocol version ${Protocol.version} only`)
        );
      }).pipe(Effect.ignore)
    );

  return {
    ringSize: options.ringSize,
    runtimes: () =>
      Array.from(entries, ([runtime, entry]) => ({
        runtime,
        runtimeId: entry.runtimeId,
        values: entry.values,
        actions: entry.actions,
        writes: entry.writes,
        attached: entry.connection !== undefined,
        fill: entry.ring.fill(),
        dropped: entry.ring.dropped(),
      })),
    catalog: (runtime) =>
      Effect.suspend(() => {
        const entry = entries.get(runtime);
        return entry === undefined ? Effect.fail(notFound(runtime)) : Effect.succeed(entry.catalog);
      }),
    log: (runtime) =>
      Effect.suspend(() => {
        const entry = entries.get(runtime);
        return entry === undefined
          ? Effect.fail(notFound(runtime))
          : Effect.succeed({
              records: entry.ring.read(),
              fill: entry.ring.fill(),
              dropped: entry.ring.dropped(),
            });
      }),
    snapshot,
    act,
    sorus,
    serve,
    apply,
  };
};
