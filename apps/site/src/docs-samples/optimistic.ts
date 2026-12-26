// Printed by docs/public/work/optimistic.md.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

// #region likes
/** The server refused the like, such as for a deleted message. */
class LikeRefused extends Frond.Failure.Tagged("LikeRefused")({
  recovery: "none",
  report: "expected",
}) {}

// How the app sends a like. The host and each test provide it; it answers the server's count.
const SendLike = Context.Reference<(messageId: string) => Effect.Effect<number, LikeRefused>>(
  "app/SendLike",
  {
    defaultValue: () => {
      throw new Error("app/SendLike is not provided: provide it around Frond.Runtime.start");
    },
  }
);

class Likes extends Frond.Node(
  {
    name: "Likes",
    key: Frond.Key.structure<{ readonly messageId: string }>(),
    result: Frond.Result.type<{ $count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      like: Frond.Operation(
        function* (context) {
          return yield* Frond.Journal.stage(
            (stage) =>
              Effect.gen(function* () {
                // The guess, written before the request: every reader sees it at once.
                yield* Frond.Journal.update(stage, (read, write) =>
                  write(context.result.$count, read(context.result.$count) + 1)
                );
                const count = yield* (yield* SendLike)(context.key.messageId);
                // The server's count replaces the guess as the stage lands.
                yield* Frond.Journal.update(stage, (_read, write) =>
                  write(context.result.$count, count)
                );
              }),
            { optimistic: true }
          );
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}

// #endregion

export { LikeRefused, Likes, SendLike };
