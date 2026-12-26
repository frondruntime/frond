// docs/public/start/index.md prints the regions of this file.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";

// #region room
export class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ title: string; $joined: Box<boolean>; $viewers: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          title: `Room ${context.key.roomId}`,
          $joined: Box.make(context.realm, false),
          $viewers: Box.make(context.realm, 0),
        });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      join: Frond.Operation(
        function* (context) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$joined, true);
              write(context.result.$viewers, read(context.result.$viewers) + 1);
            })
          );
        },
        // A second click while the first join runs shares its answer.
        { admission: "join", timeout: "5 seconds" }
      ),
    },
  }
) {}
// #endregion

// #region chat
export class Chat extends Frond.Node(
  {
    name: "Chat",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ $messages: Box<readonly string[]> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $messages: Box.make(context.realm, [] as ReadonlyArray<string>),
        });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      send: Frond.Operation(
        function* (context, text: string) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$messages, [...read(context.result.$messages), text]);
            })
          );
          return text;
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
// #endregion

// #region run
export function runChat(realm: Frond.RuntimeOptions["realm"]) {
  return Effect.gen(function* () {
    const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
    const key = { roomId: "general" };

    return yield* Effect.gen(function* () {
      const { result: room } = yield* runtime.handle(Room, key).read;
      yield* runtime.handle(Room, key).operations.join();
      const sent = yield* runtime.handle(Chat, key).operations.send("hello");
      return { title: room.title, sent };
    }).pipe(Effect.ensuring(runtime.stop));
  });
}
// #endregion
