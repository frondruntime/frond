// The replies to one message. A thread is keyed by its room and its message, and reads its room
// through `Frond.Dependency.on(Room, { roomId: key.roomId })`, so every thread of a room shares that
// room's instance. It holds no copy of the messages: its replies are a Sorus computed over the
// room's box, so a reply the room's live body receives shows in the thread at once.
import { Frond } from "@frondruntime/core";
import { Computed } from "@frondruntime/sorus";
import { Effect } from "effect";
import type { Message } from "../protocol/chat";
import { Room } from "./room";

export class Thread extends Frond.Node(
  {
    name: "Thread",
    key: Frond.Key.structure<{ readonly roomId: string; readonly messageId: string }>(),
    result: Frond.Result.type<{
      $root: Computed<Message | undefined>;
      $replies: Computed<ReadonlyArray<Message>>;
    }>(),
    dependencies: Frond.Dependencies((key) => ({
      room: Frond.Dependency.on(Room, { roomId: key.roomId }),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { $messages } = context.dependencies.room.result;
        const { messageId } = context.key;
        return yield* Effect.succeed({
          $root: Computed.make(context.realm, (read) =>
            read($messages).find((message) => message.messageId === messageId)
          ),
          $replies: Computed.make(context.realm, (read) =>
            read($messages).filter((message) => message.replyTo === messageId)
          ),
        });
      },
      { timeout: "1 second" }
    ),
    operations: {
      // A reply is a post to the room: the room's own operation sends it, in the room's order.
      reply: Frond.Operation(
        function* (context, text: string) {
          return yield* context.dependencies.room.operations.post({
            text,
            replyTo: context.key.messageId,
          });
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}
