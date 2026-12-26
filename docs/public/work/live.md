---
title: Live work and channels
description: Read when a node keeps a poll, a socket, or a feed running while it is ready, or takes input the host publishes.
---

## Example

`Ticker` is the chat app's price for one symbol. Its live body polls the price once a second and writes it into the result's box with `context.update`; a failed poll keeps the last price.

<!-- region live.ts#ticker -->

A channel carries values from the host to a live body. `Unread` counts each value published on `sent`.

<!-- region live.ts#channel -->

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
| `live: Frond.Live(function* (context) { ... })` | A field of a node's behavior: a generator that runs as the node's live body. `context` is a `LiveContext`: the refresh context's `result`, `key`, `dependencies`, `params`, `realm`, `update`, and `self<Ticker>()`, plus `subscribe`. A second argument, `LiveOptions`, may hold `defects: "opaque"`, which keeps a defect's text out of every outlet ([Observability](../tools/observability.md)). |
| `Frond.Channel.define<A>(name)` | A `Channel<A>`. `name` is for tools and messages. |
| `context.publish(channel, value)` | Hands `value` to every current subscriber and returns `void`. It is never staged, so a call that fails does not retract it. Every node context has it. |
| `context.subscribe(channel, options?)` | A `Stream<A>` of values published from now until the run, or the incarnation for an acquire, ends. Single use. |
| `runtime.publish(channel, value)` | The host's `publish`. Does nothing once `runtime.stop` began. In a component, `usePublish` ([React](../react/react.md)) answers it. |
| `runtime.subscribe(channel, options?)` | A `Stream<A>` that registers when it runs and releases when that run ends. Each run subscribes anew. |
| `SubscribeOptions` | `{ capacity?: number }`, a whole number of at least 1; the default is 1024. Another value throws `RangeError`. |

## See also

- [Lifetime and cleanup](../failures/lifetime.md): the scope a live run closes in
- [Params and refresh](../nodes/refresh.md): params a live body restarts on
- [Operations](./operations.md): `context.update` in a call
- [React](../react/react.md): `usePublish`
