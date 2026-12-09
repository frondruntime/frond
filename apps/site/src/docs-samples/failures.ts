// Printed by docs/public/failures/failures.md.
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

// #region outbox
// The class classifies its failure: a send may succeed later, and the app expects it.
class Undelivered extends Frond.Failure.Tagged("Undelivered")<{
  readonly roomId: string;
  readonly detail: string;
}>({ recovery: "retry", report: "expected", fields: ["roomId"] }) {}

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
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}

// #endregion

export { Outbox, Undelivered };
