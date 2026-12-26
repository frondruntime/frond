// One chat room, by its id. The acquire opens the room's history; the live body follows what the
// server pushes about it while the room is Ready; `join` and `post` change it through the server.
// The composer's draft is plain UI state in the same result, written by the component directly.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect, Schedule, Stream } from "effect";
import type { Message, RoomDetail } from "../protocol/chat";
import { Session, tokenOf } from "./session";
import { Transport } from "./transport";

/** Adds `message` to `messages` unless it is there already: the post's answer and the push race. */
const withMessage = (messages: ReadonlyArray<Message>, message: Message) =>
  messages.some((each) => each.messageId === message.messageId) ? messages : [...messages, message];

/** The server's history, plus any message held here that it does not list yet, such as a push. */
const merged = (held: ReadonlyArray<Message>, loaded: ReadonlyArray<Message>) =>
  held.reduce(withMessage, loaded);

export class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{
      title: string;
      /** The last message of the history the acquire loaded, where the live feed starts. */
      historyEnd: string | null;
      $members: Box<number>;
      $messages: Box<ReadonlyArray<Message>>;
      $joined: Box<boolean>;
      $draft: Box<string>;
    }>(),
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      session: Frond.Dependency.on(Session),
    })),
    // The app marks a room stale when it comes back to it, and a refresh loads its history again.
    resultValidity: { policy: "manual" },
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport, session } = context.dependencies;
        const room: RoomDetail = yield* transport.result.OpenRoom({
          token: tokenOf(session),
          roomId: context.key.roomId,
        });
        return {
          title: room.title,
          historyEnd: room.messages.at(-1)?.messageId ?? null,
          $members: Box.make(context.realm, room.members),
          $messages: Box.make(context.realm, room.messages),
          $joined: Box.make(context.realm, false),
          $draft: Box.make(context.realm, ""),
        };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { transport, session } = context.dependencies;
        const room = yield* transport.result.OpenRoom({
          token: tokenOf(session),
          roomId: context.key.roomId,
        });
        // Merged by id, not replaced: a message the live feed pushed meanwhile stays.
        context.update((read, write) => {
          write(context.result.$members, room.members);
          write(context.result.$messages, merged(read(context.result.$messages), room.messages));
        });
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      join: Frond.Operation(
        function* (context) {
          const { transport, session } = context.dependencies;
          const { members } = yield* transport.result.Join({
            token: tokenOf(session),
            roomId: context.key.roomId,
          });
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) => {
              write(context.result.$joined, true);
              write(context.result.$members, members);
            })
          );
        },
        // A second click while the first join runs shares its answer.
        { admission: "join", timeout: "10 seconds" }
      ),
      post: Frond.Operation(
        function* (context, input: { readonly text: string; readonly replyTo: string | null }) {
          const { transport, session } = context.dependencies;
          const message = yield* transport.result.Post({
            token: tokenOf(session),
            roomId: context.key.roomId,
            text: input.text,
            replyTo: input.replyTo,
          });
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) =>
              write(context.result.$messages, withMessage(read(context.result.$messages), message))
            )
          );
          return message;
        },
        // Messages go out in the order they were sent.
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
    live: Frond.Live(function* (context) {
      const { transport, session } = context.dependencies;
      // The last message the feed delivered, in the server's order, so each attempt resumes after
      // it and a reconnect misses none. A post's own answer never moves it: a message posted
      // while the feed was down may sit before it on the server.
      let cursor = context.result.historyEnd;
      const follow = Stream.suspend(() =>
        transport.result.Follow({
          token: tokenOf(session),
          roomId: context.key.roomId,
          after: cursor,
        })
      ).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event._tag === "Posted") {
              cursor = event.message.messageId;
            }
            context.update((read, write) => {
              switch (event._tag) {
                case "Posted":
                  write(
                    context.result.$messages,
                    withMessage(read(context.result.$messages), event.message)
                  );
                  return;
                case "Members":
                  write(context.result.$members, event.members);
                  return;
              }
            });
          })
        )
      );
      // A live body handles its own failures: follow again after a dropped stream.
      yield* follow.pipe(
        Effect.tapError((error) => Effect.logWarning("room feed dropped", error)),
        Effect.retry(Schedule.spaced("1 second")),
        Effect.ignore
      );
    }),
  }
) {
  /** Keeps what the person is typing. UI state: written directly, outside any operation. */
  setDraft(text: string): void {
    Realm.update(this.realm, (_read, write) => write(this.result.$draft, text));
  }
}
