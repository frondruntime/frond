# Live work and channels

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/live.md.

Sections: Example, Rules, Answers, See also.

## Example

`Ticker` is the chat app's price for one symbol. Its live body polls the price once a second and writes it into the result's box with `context.update`; a failed poll keeps the last price.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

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
```

A channel carries values from the host to a live body. `Unread` counts each value published on `sent`.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect, Stream } from "effect";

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
```

## Rules

- A live body starts once per incarnation after the acquire lands `Ready`, and never delays it. A refresh that lands other params closes the run and starts it again with them.
- A live body yields only Effects that cannot fail, so it handles each failure itself: a poll catches its own, a dropped stream retries with `Effect.retry`. A defect ends the run until a refresh lands other params, or the next incarnation.
- A live body writes with `context.update` outside the lane and sets its own demand: it runs until the incarnation ends, and a poll that should pause while unwatched wraps itself in Sorus's `Program.whileObserved` ([Sorus](https://sorus.frondruntime.dev/docs/)).
- A channel is the object `Frond.Channel.define` answers. Two channels with one name are distinct, so share the object, not the name.
- `context.subscribe` receives from the call, so a publish made before its stream runs is kept. `runtime.subscribe` receives from when its stream runs, so a publish before that is lost, one made between forking the stream and the fiber starting included. A publish before either moment is lost.
- Each subscription holds a sliding queue that drops its oldest value when full.

## Answers

| Call | Answers |
| --- | --- |
| `live: Frond.Live(function* (context) { ... })` | A field of a node's behavior: a generator that runs as the node's live body. `context` is a `LiveContext`: the refresh context's `result`, `key`, `dependencies`, `params`, `realm`, `update`, and `self<Ticker>()`, plus `subscribe`. A second argument, `LiveOptions`, may hold `defects: "opaque"`, which keeps a defect's text out of every outlet ([Observability](https://frondruntime.dev/docs/tools/observability)). |
| `Frond.Channel.define<A>(name)` | A `Channel<A>`. `name` is for tools and messages. |
| `context.publish(channel, value)` | Hands `value` to every current subscriber and returns `void`. It is never staged, so a call that fails does not retract it. Every node context has it. |
| `context.subscribe(channel, options?)` | A `Stream<A>` of values published from now until the run, or the incarnation for an acquire, ends. Single use. |
| `runtime.publish(channel, value)` | The host's `publish`. Does nothing once `runtime.stop` began. In a component, `usePublish` ([React](https://frondruntime.dev/docs/react/react)) answers it. |
| `runtime.subscribe(channel, options?)` | A `Stream<A>` that registers when it runs and releases when that run ends. Each run subscribes anew. |
| `SubscribeOptions` | `{ capacity?: number }`, a whole number of at least 1; the default is 1024. Another value throws `RangeError`. |

## See also

- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): the scope a live run closes in
- [Params and refresh](https://frondruntime.dev/docs/nodes/refresh): params a live body restarts on
- [Operations](operations.md): `context.update` in a call
- [React](https://frondruntime.dev/docs/react/react): `usePublish`
