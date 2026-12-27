// A follower's reads: a `frond-hub` that finds its port taken binds nothing and answers each read
// by asking the owner's read routes. It checks once, at start, that the program on the port is a
// hub of this protocol version; if not, every read answers why, so the agent learns it from a tool.
// A follower whose owner went away does not take over the port: each read says to restart it.
import { Protocol } from "@frondruntime/devtools";
import { Effect, Schema } from "effect";
import { RuntimeNotFound } from "./hub";
import {
  ActAnswer,
  ActFailure,
  ActionsAnswer,
  ActionsFailure,
  EventsAnswer,
  HubAnswerUnreadable,
  type HubReads,
  HubUnreachable,
  LogAnswer,
  NodeAnswer,
  NodeFailure,
  RuntimesAnswer,
  SorusAnswer,
  SorusFailure,
  StateAnswer,
  StateFailure,
} from "./reads";

/** What the owner answers at `/hub`, to tell it from another program on the port. */
export const Identity = Schema.Struct({
  hub: Schema.Literal("frond-hub"),
  version: Schema.Literal(Protocol.version),
});

/**
 * Follows the hub whose read routes start at `readUrl`, `http://127.0.0.1:<port>/read`, and
 * answers reads that ask it. Never fails: a hub it cannot reach or read shows in each read.
 */
export const follow = (readUrl: string): Effect.Effect<HubReads> =>
  Effect.gen(function* () {
    const unreachable = new HubUnreachable({
      message:
        `The frond-hub this MCP server follows, at ${readUrl}, did not answer: it has exited. ` +
        "Restart this MCP server to take its port, or start another frond-hub.",
    });
    const unreadable = new HubAnswerUnreadable({
      message:
        `The program at ${readUrl} is not a frond-hub of protocol version ${Protocol.version}: ` +
        "another program holds the port, or a hub of another version. Start the hub with " +
        "--port <n> on a free port, and attach apps to that port.",
    });

    const answer = <A, E>(
      path: string,
      query: Record<string, string | number | undefined>,
      success: Schema.Decoder<A>,
      failure: Schema.Decoder<E>,
      posted?: unknown
    ): Effect.Effect<A, E | HubUnreachable | HubAnswerUnreadable> =>
      Effect.gen(function* () {
        // `path` is the route's own, from the hub's origin: a read under `/read`, or `/act`.
        const url = new URL(path, readUrl);
        for (const [name, value] of Object.entries(query)) {
          if (value !== undefined) {
            url.searchParams.set(name, String(value));
          }
        }
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetch(
              url,
              posted === undefined
                ? { signal }
                : {
                    signal,
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(posted),
                  }
            ),
          catch: () => unreachable,
        });
        // A stopping owner ends the reads it was still answering with an empty 503.
        if (response.status === 503) {
          return yield* Effect.fail(unreachable);
        }
        const body = yield* Effect.tryPromise({
          try: () => response.json(),
          catch: () => unreadable,
        });
        if (response.ok) {
          return yield* Effect.mapError(
            Schema.decodeUnknownEffect(success)(body),
            () => unreadable
          );
        }
        const error = yield* Effect.mapError(
          Schema.decodeUnknownEffect(failure)(body),
          () => unreadable
        );
        return yield* Effect.fail(error);
      });

    // A program that answered something other than a hub's identity stays refused for this
    // process's life; an owner that did not answer at all may only be starting, so reads still ask.
    const refused = yield* Effect.match(answer("/read/hub", {}, Identity, Schema.Never), {
      onFailure: (error) => error._tag === "HubAnswerUnreadable",
      onSuccess: () => false,
    });
    const read = <A, E>(
      path: string,
      query: Record<string, string | number | undefined>,
      success: Schema.Decoder<A>,
      failure: Schema.Decoder<E>,
      body?: unknown
    ) => (refused ? Effect.fail(unreadable) : answer(path, query, success, failure, body));

    return {
      listRuntimes: () => read("/read/runtimes", {}, RuntimesAnswer, Schema.Never),
      listActions: ({ runtime }) =>
        read("/read/actions", { runtime }, ActionsAnswer, ActionsFailure),
      readState: ({ runtime }) => read("/read/state", { runtime }, StateAnswer, StateFailure),
      readNode: (input) => read("/read/node", { ...input }, NodeAnswer, NodeFailure),
      readEvents: (query) => read("/read/events", { ...query }, EventsAnswer, RuntimeNotFound),
      searchLog: (query) => read("/read/log", { ...query }, LogAnswer, RuntimeNotFound),
      readSorus: ({ runtime }) => read("/read/sorus", { runtime }, SorusAnswer, SorusFailure),
      act: (input) => read("/act", {}, ActAnswer, ActFailure, input),
    };
  });
