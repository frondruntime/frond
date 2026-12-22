// Printed by docs/public/work/recipes.md.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";

// #region confirm
class Seats extends Frond.Node(
  {
    name: "Seats",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $held: Box<boolean> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $held: Box.make(context.realm, false) });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      hold: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          context.update((_read, write) => write(context.result.$held, true));
        },
        { admission: "join", timeout: "10 seconds" }
      ),
      // Safe to run when the hold never landed.
      release: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          context.update((_read, write) => write(context.result.$held, false));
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
          context.update((_read, write) => write(context.result.$balance, balance - price));
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

const Book = Frond.Workflow.define({
  name: "Book",
  program: (runtime, price: number) =>
    Effect.gen(function* () {
      yield* runtime.handle(Seats).operations.hold();
      yield* runtime.handle(Wallet).operations.charge(price);
    }),
  recover: (_cause, runtime) => runtime.handle(Seats).operations.release(),
});

// #endregion

export { Book, Seats, Wallet };
