// Printed by docs/public/failures/failures.md.
import { Frond } from "@frondruntime/core";
import { Data, Effect } from "effect";

// #region outbox
class Undelivered extends Data.TaggedError("Undelivered")<{
  readonly roomId: string;
  readonly detail: string;
}> {}

class Outbox extends Frond.Node(
  {
    name: "Outbox",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<void>(),
  },
  {
    acquire: Frond.Acquire(function* () {}, { timeout: "5 seconds" }),
    operations: {
      send: Frond.Operation(
        function* (context) {
          return yield* Effect.fail(
            new Undelivered({ roomId: context.key.roomId, detail: "socket closed" })
          );
        },
        {
          admission: "queue",
          timeout: "5 seconds",
          failures: {
            Undelivered: { recovery: "retry", report: "expected", fields: ["roomId"] },
            default: { recovery: "none", report: "report" },
          },
        }
      ),
    },
  }
) {}

// #endregion

export { Outbox, Undelivered };
