// The owner's one HTTP server: attachments dial `/attach` for a WebSocket, and followers read
// the hub at `/read/...`, both on one loopback port. What the hub serves is the app's data as it
// is, so only this machine may reach it, and no web page may read it:
//
// - It binds 127.0.0.1 alone, and refuses any request whose `Host` is not a loopback name, so a
//   page on another site cannot reach it through a DNS name rebound to 127.0.0.1.
// - `/attach` takes a dial with no `Origin`, from a process, or with a loopback one, from a page
//   of an app served on this machine, and refuses a page of any other site.
// - `/read/...` and `/act` refuse any request that carries an `Origin`: a follower is a process
//   and sends none, so a request with one comes from a web page, which may not read or act.
import { BunHttpServer } from "@effect/platform-bun";
import { Protocol } from "@frondruntime/devtools";
import { Context, Duration, Effect, Layer, Schema, type Scope } from "effect";
import {
  HttpRouter,
  HttpServer,
  type HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { ActionRefused, makeHub, type Observed } from "./hub";
import { type HubReads, LogKind, localReads, SorusDetail } from "./reads";

/** What a hub is started with. */
export interface StartOptions {
  /** The port to listen on; 0 takes any free port. The default is `Protocol.defaultPort`. */
  readonly port?: number;
  /** How many events the hub keeps per runtime. The default is 10,000. */
  readonly ringSize?: number;
  /** How long a read of a runtime's state waits for its answer. The default is 5 seconds. */
  readonly answerTimeout?: Duration.Input;
  /**
   * Sees every frame the hub receives and sends, and every connection's close, in order: the seam
   * a session recorder hooks into. None by default.
   */
  readonly observe?: (observed: Observed) => void;
}

/** A running hub's urls. */
export interface Started {
  /** The port it listens on. */
  readonly port: number;
  /** The url an app attaches to, for `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`. */
  readonly attachUrl: string;
  /** Where its read routes start, for a follower: `http://127.0.0.1:<port>/read`. */
  readonly readUrl: string;
}

/** Another program, or another hub, already listens on the port. */
export class PortTaken extends Schema.TaggedError<PortTaken>()("PortTaken", {
  port: Schema.Number,
}) {}

/** The urls of a hub on `port`. */
export const urlsOf = (port: number): Started => ({
  port,
  attachUrl: `ws://127.0.0.1:${port}${Protocol.attachPath}`,
  readUrl: `http://127.0.0.1:${port}/read`,
});

/** How many records each runtime's log keeps unless the hub is told another number. */
export const defaultRingSize = 10_000;
const defaultAnswerTimeout: Duration.Input = "5 seconds";
const loopbackNames = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Whether `authority`, a `host[:port]`, names this machine; anything unreadable does not.
const isLoopbackHost = (authority: string | undefined): boolean => {
  if (authority === undefined) {
    return false;
  }
  try {
    return loopbackNames.has(new URL(`http://${authority}`).hostname);
  } catch {
    return false;
  }
};

// Whether `origin` is a page served from this machine, over http or https.
const isLoopbackOrigin = (origin: string): boolean => {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && loopbackNames.has(url.hostname)
    );
  } catch {
    return false;
  }
};

const forbidden = HttpServerResponse.empty({ status: 403 });

// The status each failure of a read answers with; its body is the failure's tag and message.
const failureStatus: Record<string, number> = {
  ActionRefused: 422,
  RuntimeNotFound: 404,
  NodeNotFound: 404,
  SorusNotDeclared: 404,
  CatalogNotSent: 404,
  RuntimeDetached: 409,
  AnswerTimedOut: 504,
};

const WholeNumber = Schema.FiniteFromString.check(Schema.isInt());

// A read route: refuses a request with an `Origin`, decodes the query, and answers the read's
// value as JSON, or its failure with a status and the failure's `_tag` and `message`.
const readRoute = <Q, A, E extends { readonly _tag: string; readonly message: string }>(
  path: string,
  query: Schema.Codec<Q, Readonly<Record<string, string | ReadonlyArray<string> | undefined>>>,
  read: (query: Q) => Effect.Effect<A, E>
) =>
  HttpRouter.add("GET", `/read${path}`, (request) =>
    request.headers["origin"] !== undefined
      ? Effect.succeed(forbidden)
      : HttpServerRequest.schemaSearchParams(query).pipe(
          Effect.flatMap((decoded) => read(decoded)),
          Effect.map((value) => HttpServerResponse.jsonUnsafe(value)),
          Effect.catch((error) =>
            Effect.succeed(
              error._tag === "SchemaError"
                ? HttpServerResponse.empty({ status: 400 })
                : HttpServerResponse.jsonUnsafe(
                    { _tag: error._tag, message: error.message },
                    { status: failureStatus[error._tag] ?? 500 }
                  )
            )
          )
        )
  );

// The one write route, `POST /act`, for a follower's write tools: its body is
// `{ runtime, runtimeId, action }`, the action checked as the attachment checks the hub's frames.
const actRoute = (reads: HubReads) =>
  HttpRouter.add("POST", "/act", (request) =>
    request.headers["origin"] !== undefined
      ? Effect.succeed(forbidden)
      : HttpServerRequest.schemaBodyJson(ActBody).pipe(
          Effect.flatMap(({ runtime, runtimeId, action }) => {
            const decoded = Protocol.actionOf(action);
            return decoded === undefined
              ? Effect.succeed(HttpServerResponse.empty({ status: 400 }))
              : Effect.map(reads.act({ runtime, runtimeId, action: decoded }), (value) =>
                  HttpServerResponse.jsonUnsafe(value)
                );
          }),
          Effect.catch((error) =>
            Effect.succeed(
              error._tag === "SchemaError" || error._tag === "HttpServerError"
                ? HttpServerResponse.empty({ status: 400 })
                : HttpServerResponse.jsonUnsafe(failureBody(error), {
                    status: failureStatus[error._tag] ?? 500,
                  })
            )
          )
        )
  );

// A failure as a follower decodes it: its tag and message, and an `ActionRefused`'s reason.
const failureBody = (error: { readonly _tag: string; readonly message: string }) =>
  error instanceof ActionRefused
    ? { _tag: error._tag, message: error.message, reason: error.reason }
    : { _tag: error._tag, message: error.message };

const ActBody = Schema.Struct({
  runtime: Schema.String,
  runtimeId: Schema.String,
  action: Schema.Unknown,
});

const readRoutes = (reads: HubReads) =>
  Layer.mergeAll(
    actRoute(reads),
    readRoute("/hub", Schema.Struct({}), () =>
      Effect.succeed({ hub: "frond-hub", version: Protocol.version })
    ),
    readRoute("/runtimes", Schema.Struct({}), reads.listRuntimes),
    readRoute("/sorus", Schema.Struct({ runtime: Schema.String }), reads.readSorus),
    readRoute("/actions", Schema.Struct({ runtime: Schema.String }), reads.listActions),
    readRoute("/state", Schema.Struct({ runtime: Schema.String }), reads.readState),
    readRoute(
      "/node",
      Schema.Struct({
        runtime: Schema.String,
        node: Schema.String,
        keyText: Schema.String,
        sorus: Schema.optionalKey(SorusDetail),
      }),
      reads.readNode
    ),
    readRoute(
      "/events",
      Schema.Struct({
        runtime: Schema.String,
        limit: Schema.optionalKey(WholeNumber.check(Schema.isGreaterThanOrEqualTo(0))),
        afterIndex: Schema.optionalKey(Schema.FiniteFromString),
        tag: Schema.optionalKey(Schema.String),
        node: Schema.optionalKey(Schema.String),
        keyText: Schema.optionalKey(Schema.String),
        incarnation: Schema.optionalKey(WholeNumber),
        job: Schema.optionalKey(WholeNumber),
      }),
      reads.readEvents
    ),
    readRoute(
      "/log",
      Schema.Struct({
        runtime: Schema.String,
        kind: Schema.optionalKey(LogKind),
        text: Schema.optionalKey(Schema.String),
        node: Schema.optionalKey(Schema.String),
        incarnation: Schema.optionalKey(WholeNumber),
        code: Schema.optionalKey(Schema.String),
        level: Schema.optionalKey(Schema.String),
        afterIndex: Schema.optionalKey(WholeNumber),
        limit: Schema.optionalKey(WholeNumber.check(Schema.isGreaterThanOrEqualTo(0))),
      }),
      reads.searchLog
    )
  );

// Whether a defect is Bun's refusal to bind a port another socket holds.
const isPortTaken = (defect: unknown): boolean =>
  typeof defect === "object" && defect !== null && Reflect.get(defect, "code") === "EADDRINUSE";

const hostGuard = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      isLoopbackHost(request.headers["host"]) ? httpEffect : Effect.succeed(forbidden)
    ),
  { global: true }
);

const validated = (options: StartOptions) =>
  Effect.sync(() => {
    const port = options.port ?? Protocol.defaultPort;
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
      throw new RangeError(`port must be a whole number from 0 to 65535, got ${port}`);
    }
    const ringSize = options.ringSize ?? defaultRingSize;
    if (!Number.isInteger(ringSize) || ringSize < 1) {
      throw new RangeError(`ringSize must be a whole number of at least 1, got ${ringSize}`);
    }
    const answerTimeout = Duration.fromInput(options.answerTimeout ?? defaultAnswerTimeout);
    if (answerTimeout._tag === "None") {
      throw new RangeError("answerTimeout must be a duration");
    }
    return { port, ringSize, answerTimeout: answerTimeout.value };
  });

/**
 * Starts a hub on 127.0.0.1 and answers its urls with its reads once it listens; closing the scope
 * stops it and ends every attachment's connection. Fails with `PortTaken` when another program
 * holds the port, and dies with a `RangeError` for an option out of range.
 */
export const own = (
  options: StartOptions = {}
): Effect.Effect<
  { readonly started: Started; readonly reads: HubReads },
  PortTaken | HttpServerError.ServeError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const { port, ringSize, answerTimeout } = yield* validated(options);
    const { observe } = options;
    const hub = makeHub(
      observe === undefined ? { ringSize, answerTimeout } : { ringSize, answerTimeout, observe }
    );
    const reads = localReads(hub);

    const attach = HttpRouter.add("GET", Protocol.attachPath, (request) => {
      const origin = request.headers["origin"];
      if (origin !== undefined && !isLoopbackOrigin(origin)) {
        return Effect.succeed(forbidden);
      }
      if (request.headers["upgrade"]?.toLowerCase() !== "websocket") {
        return Effect.succeed(HttpServerResponse.empty({ status: 426 }));
      }
      return request.upgrade.pipe(
        Effect.flatMap(hub.serve),
        // Bun answers an upgraded request itself; this response is never sent.
        Effect.as(HttpServerResponse.empty()),
        Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400 })))
      );
    });

    const app = Layer.mergeAll(attach, readRoutes(reads), hostGuard);
    const served = HttpRouter.serve(app, { disableLogger: true, disableListenLog: true }).pipe(
      // Bun's stop waits for open sockets, and the attachments' sockets close only after the
      // routes' scope does, so a stop before it would wait out its grace for nothing.
      Layer.provideMerge(
        BunHttpServer.layer({ hostname: "127.0.0.1", port, disablePreemptiveShutdown: true })
      )
    );
    // Bun throws when the port is taken, which reaches here as a defect.
    const services = yield* Layer.build(served).pipe(
      Effect.catchDefect((defect) =>
        isPortTaken(defect) ? Effect.fail(new PortTaken({ port })) : Effect.die(defect)
      )
    );
    const { address } = Context.get(services, HttpServer.HttpServer);
    return {
      started: urlsOf(address._tag === "UnixPathAddress" ? port : address.port),
      reads,
    };
  });

/**
 * Starts a hub on 127.0.0.1 and answers its urls once it listens; closing the scope stops it and
 * ends every attachment's connection. Fails with `PortTaken` when another program holds the port,
 * and dies with a `RangeError` for an option out of range.
 */
export const start = (
  options: StartOptions = {}
): Effect.Effect<Started, PortTaken | HttpServerError.ServeError, Scope.Scope> =>
  Effect.map(own(options), ({ started }) => started);
