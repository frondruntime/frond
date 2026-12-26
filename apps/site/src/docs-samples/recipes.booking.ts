// Printed by docs/public/work/recipes.md.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";

// #region confirm
class Seats extends Frond.Node(
  {
    name: "Seats",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $held: Box<ReadonlyArray<string>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $held: Box.make<ReadonlyArray<string>>(context.realm, []),
        });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      hold: Frond.Operation(
        function* (context, booking: string) {
          yield* Effect.void;
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) =>
              write(context.result.$held, [...read(context.result.$held), booking])
            )
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
      // Frees this booking's seat alone, and does nothing when its hold never landed.
      release: Frond.Operation(
        function* (context, booking: string) {
          yield* Effect.void;
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) =>
              write(
                context.result.$held,
                read(context.result.$held).filter((held) => held !== booking)
              )
            )
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
    },
  }
) {}

class Wallet extends Frond.Node(
  {
    name: "Wallet",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $balance: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $balance: Box.make(context.realm, 10) });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      charge: Frond.Operation(
        function* (context, price: number) {
          const balance = Realm.untracked(context.realm, (read) => read(context.result.$balance));
          if (price > balance) {
            return yield* Effect.fail("insufficient funds" as const);
          }
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) =>
              write(context.result.$balance, balance - price)
            )
          );
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

const Book = Frond.Workflow.define({
  name: "Book",
  // `id` is new for each booking, so a run's `recover` can name the seat that run held.
  program: (runtime, booking: { readonly id: string; readonly price: number }) =>
    Effect.gen(function* () {
      yield* runtime.handle(Seats).operations.hold(booking.id);
      yield* runtime.handle(Wallet).operations.charge(booking.price);
    }),
  recover: (_cause, runtime, booking) => runtime.handle(Seats).operations.release(booking.id),
});

// #endregion

export { Book, Seats, Wallet };
