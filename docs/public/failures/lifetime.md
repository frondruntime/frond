---
title: Lifetime and cleanup
description: Read when a node opens something that must close, or when the host starts or stops a runtime.
---

## Example

`Transport` is the chat app's socket. It declares `Session` ([Dependencies](../nodes/dependencies.md)), and its acquire opens the socket with the session's token and registers the close with `Effect.acquireRelease`.

<!-- region cleanup.ts#transport -->

The test reads `Transport`, stops the runtime, and checks that the socket closed.

<!-- region cleanup.test.ts#stop -->

## A host app

The host owns the realm and the runtime. It starts the runtime, reads what the first screen needs, and shuts both down when that read fails, so a retry starts on a fresh realm. A shutdown stops the runtime before it disposes the realm. A hot reload boots the next app and waits until the tree has committed it before the old one shuts down; with React, `render` calls `root.render` inside `flushSync` from `react-dom`, since `root.render` alone returns before the tree commits ([React](../react/react.md)). A handoff that fails shuts the next app down and keeps the old one.

<!-- region host.ts#host -->

## Rules

- A resource an acquire adds to its scope closes when its incarnation ends, by an evict or
  `runtime.stop`. Build a client's layer there with `Layer.build`, because `Effect.provide(layer)`
  closes it as the acquire returns.
- Live work runs in a scope of its own, which closes before the acquire's scope, so live work never
  outlives what the acquire opened.
- An operation or refresh body has a scope that closes as the body ends, before the caller is
  answered. A resource that must outlast a call belongs in the acquire.
- A close past its `closeTimeout`, the runtime's or the acquire's own, reports a defect with
  `TimedOut` and counts as closed while its cleanup runs on unawaited. Give a node with a slow
  finalizer its own `closeTimeout`.
- Once `runtime.stop` begins, a read, call, or refresh through a handle answers `Interrupted` with
  `Stopped`. Once `runtime.stop` answers, Frond writes nothing more to the realm, so the host may dispose the
  realm then.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Runtime.start(options)` | An Effect answering a `Frond.Runtime`. `options.realm` and `options.closeTimeout`, a duration or `"unbounded"`, are required; `sinks`, `reporters` and `replace` are optional. `replace` lists the classes whose fakes run in their place for the life of the runtime, as for a demo or offline mode, each at most once: `Frond.Runtime.replace(Original, Fake)` makes one entry, and [Testing](../tools/testing.md) says what a fake must match. A fake takes no dependencies and stands in for everything under the original, so replacing `Transport` here makes no `Session`. Handles, dependents and `DependencyFailed` keep naming the original, and a class replaced twice makes the start die with a `TypeError`. Node work runs in the context it started in: a `Context.Reference` provided on this Effect reaches every body and every workflow, one provided on a read, on `stop`, or in host code outside the runtime does not, and an unprovided one reads its default. A reference's default is built once and shared by every runtime in the process, so it holds no state of its own, or throws; state that belongs to one runtime goes in a node, or is provided around `Frond.Runtime.start`. |
| `runtime.stop` | An Effect that ends every node and answers once every close has ended or run past its limit. Every caller waits on one shutdown, which a leaving caller does not cancel. |
| `runtime[Symbol.asyncDispose]` | Runs `stop` as a promise, so `await using runtime = await Effect.runPromise(Frond.Runtime.start(options))` stops the runtime when the scope ends. The realm stays the host's to dispose. |

## See also

- [Nodes and handles](../nodes/nodes.md): evict and the next read
- [Live work and channels](../work/live.md): when a live body starts and stops
