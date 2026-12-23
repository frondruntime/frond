---
title: Services and SDKs
description: Read when a node needs configuration, a server client, or a third-party SDK, or when a test must replace one.
---

## Which way to provide it

| The app has | Provide it as | Because |
| --- | --- | --- |
| Configuration, a constructor, or a client with no lifetime of its own | A `Context.Reference` with a throwing default, provided around `Frond.Runtime.start` | Every body reads it with `yield*`, and a test provides another around `Testing.start` |
| A client that opens, holds, and closes something | A node whose `acquire` opens it with `Effect.acquireRelease` and answers functions that return Effects | The node closes it on evict and stop, and its dependents end with it |
| A value a screen shows | A node with a result ([Server data](../work/server-data.md)) | Reads, validity, and refresh belong to nodes |

## Configuration

A reference with a throwing default fails loudly in a body that runs without it, where a silent default would reach production.

<!-- region services.ts#config -->

## Wrap a third-party SDK

The vendor's package is reached through a reference to its constructor, so the module never builds a client at import and a test passes a stub.

<!-- region services.ts#vendor -->

`Geocoder` builds the client in its acquire and closes it with `Effect.acquireRelease`. Its result holds functions that return Effects, never the client: `Frond.fromPromise` turns each call into an Effect whose interruption aborts the request, and `Frond.Failure.classify` says how its failure is reported. Each function runs in its caller's fiber: called inside an operation, it takes that operation's timeout and report; called anywhere else, the caller bounds and handles it.

<!-- region services.ts#geocoder -->

A client whose calls must not overlap, such as one that keeps a session, serializes them with an Effect `Semaphore` made in the same acquire.

## Provide them at start

<!-- region services.ts#start -->

## Replace it in a test

A replacement has the original's result shape. It declares no dependencies of its own, so the test provides no configuration and builds no vendor client.

<!-- region services.test.ts#fake -->

## Pitfalls

| Writing this | Does this | Write instead |
| --- | --- | --- |
| A client built at module level | Opens at import, in every test, and is never closed | A node's acquire with `Effect.acquireRelease`, or a reference to its constructor |
| A member that returns an Effect or a Promise, declared in the node class body | Puts the work on the class the UI holds, where a call gets no admission, timeout, or report | An operation, which calls functions returning Effects on the acquire's result |
| The SDK client in the result | Every caller reaches past the wrap, its failures unclassified and its calls not interruptible | Functions built on `Frond.fromPromise` |
| `Effect.promise` around the SDK call | A rejection becomes a defect, which no caller can catch by tag or classify | `Frond.fromPromise`, which fails with a tagged `PromiseError` and aborts its `AbortSignal` on interruption |
| A reference with a working default | A body that runs unprovided talks to the default in production | A default that throws, naming where to provide it |
| A secret written into a log, a report field, or a failure | Reaches the error tracker | Leave it out of `fields`, and keep it out of failure messages |

## See also

- [Lifetime and cleanup](../failures/lifetime.md): what closes a node and when
- [Failures](../failures/failures.md): classification and reports
- [Nodes and handles](./nodes.md): `Frond.fromPromise` and what the class body holds
- [Testing](../tools/testing.md): `Testing.start` and `Testing.replace`
