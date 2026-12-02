// Printed by docs/public/work/live.md.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Context, Effect, Stream } from "effect";

// #region ticker
// How the app fetches a price. The host and each test provide it.
const FetchPrice = Context.Reference<(symbol: string) => Effect.Effect<number, "Unavailable">>(
  "app/FetchPrice",
  {
    defaultValue: () => {
      throw new Error("app/FetchPrice is not provided: provide it around Frond.Runtime.start");
    },
  }
);

class Ticker extends Frond.Node(
  {
    name: "Ticker",
    key: Frond.Key.structure<{ readonly symbol: string }>(),
    result: Frond.Result.type<{ $price: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const fetchPrice = yield* FetchPrice;
        return { $price: Box.make(context.realm, yield* fetchPrice(context.key.symbol)) };
      },
      { timeout: "5 seconds" }
    ),
    live: Frond.Live(function* (context) {
      const fetchPrice = yield* FetchPrice;
      const poll = fetchPrice(context.key.symbol).pipe(
        Effect.tap((price) =>
          Effect.sync(() => context.update((_read, write) => write(context.result.$price, price)))
        ),
        // A failed poll keeps the last price; the next tick tries again.
        Effect.catchCause((cause) => Effect.logWarning("price poll failed", cause))
      );
      yield* Effect.forever(Effect.andThen(Effect.sleep("1 second"), poll));
    }),
  }
) {}
// #endregion

// #region channel
const sent = Frond.Channel.define<string>("chat.sent");

class Unread extends Frond.Node(
  {
    name: "Unread",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
      },
      { timeout: "5 seconds" }
    ),
    live: Frond.Live(function* (context) {
      yield* Stream.runForEach(context.subscribe(sent), () =>
        Effect.sync(() =>
          context.update((read, write) =>
            write(context.result.$count, read(context.result.$count) + 1)
          )
        )
      );
    }),
  }
) {}

// #endregion

export { FetchPrice, sent, Ticker, Unread };
