// A stand-in hub for the attach tests: a loopback WebSocket server on a free port that keeps every
// connection an attachment dials and hands its frames out one at a time, in order.
import type { ServerWebSocket } from "bun";
import { Effect } from "effect";
import * as Protocol from "../src/protocol";

/** A queue a test awaits: `next` answers the oldest value, or the next one to arrive. */
interface Inbox<A> {
  readonly push: (value: A) => void;
  readonly next: () => Promise<A>;
}

const makeInbox = <A>(): Inbox<A> => {
  const values: Array<A> = [];
  const waiting: Array<(value: A) => void> = [];
  return {
    push: (value) => {
      const resolve = waiting.shift();
      if (resolve === undefined) {
        values.push(value);
      } else {
        resolve(value);
      }
    },
    next: () => {
      const value = values.shift();
      if (value !== undefined) {
        return Promise.resolve(value);
      }
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
};

/** One connection an attachment dialed, as the hub sees it. */
export interface Connection {
  /** The next frame the attachment sent, decoded; a frame that does not decode fails the test. */
  readonly next: () => Promise<Protocol.AttachMessage>;
  /** The next frame that is an event, skipping nothing: any other frame fails the test. */
  readonly nextEvent: () => Promise<Protocol.Event>;
  /** Sends one text frame to the attachment. */
  readonly send: (text: string) => void;
  /** Closes the connection from the hub's side. */
  readonly close: () => void;
  /** Settles once the connection has closed, from either side. */
  readonly closed: Promise<void>;
}

/** A hub on a loopback port; see the module comment. */
export interface Hub {
  /** The url an attachment dials to reach this hub. */
  readonly url: string;
  /** The next connection an attachment opens, or the oldest one not yet handed out. */
  readonly connection: () => Promise<Connection>;
  /** How many connections the hub has accepted so far. */
  readonly accepted: () => number;
  /** Stops the server and closes every connection. */
  readonly stop: () => void;
}

interface Session {
  readonly frames: Inbox<string>;
  readonly closed: () => void;
  readonly closing: Promise<void>;
}

const makeSession = (): Session => {
  let closed: () => void = () => undefined;
  const closing = new Promise<void>((resolve) => {
    closed = resolve;
  });
  return { frames: makeInbox<string>(), closed, closing };
};

/** Starts a hub on a free loopback port. */
export const startHub = (): Hub => {
  const connections = makeInbox<Connection>();
  let accepted = 0;
  const server = Bun.serve<Session>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request, { data: makeSession() })
        ? undefined
        : new Response("not a websocket", { status: 400 }),
    websocket: {
      open: (socket: ServerWebSocket<Session>) => {
        accepted += 1;
        const { frames, closing } = socket.data;
        const next = async (): Promise<Protocol.AttachMessage> => {
          const frame = await frames.next();
          const message = Protocol.decodeAttachFrame(frame);
          if (message === undefined) {
            throw new Error(`the hub received a frame that does not decode: ${frame}`);
          }
          return message;
        };
        connections.push({
          next,
          nextEvent: async () => {
            const message = await next();
            if (message._tag !== "Event") {
              throw new Error(`the hub expected an event and received ${message._tag}`);
            }
            return message;
          },
          send: (text) => {
            socket.send(text);
          },
          close: () => socket.close(),
          closed: closing,
        });
      },
      message: (socket: ServerWebSocket<Session>, message: string | Buffer) => {
        socket.data.frames.push(typeof message === "string" ? message : message.toString());
      },
      close: (socket: ServerWebSocket<Session>) => {
        socket.data.closed();
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}${Protocol.attachPath}`,
    connection: connections.next,
    accepted: () => accepted,
    stop: () => {
      void server.stop(true);
    },
  };
};

/** Runs an Effect that cannot fail to its value. */
export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** A port nothing listens on: a server is started on a free port, then stopped. */
export const closedPort = (): number => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = server.port ?? 0;
  void server.stop(true);
  return port;
};
