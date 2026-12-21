---
title: Testing
description: "Read when writing a test for nodes: starting a test runtime, standing a fake in for a node class, moving time, and waiting for work to end."
---

## Example

`Testing.start` makes a runtime for one test. `Testing.ready` replaces `Room` with a value the test makes; `join` still runs against it.

<!-- region testing.test.ts#ready -->

`Testing.replace` runs a fake class in `Session`'s place, so the name store is never read. The event for the acquire carries the original name.

<!-- region testing.test.ts#replace -->

## Rules

- Hold the runtime with `await using`, so `stop` runs even when an assertion throws. `stop` dies with an `AggregateError` when the scheduler reported defects.
- A `Testing.ready` fake makes one result per incarnation and keeps the original's operations, run against that result. It reads no dependencies and runs no live body; its refresh does nothing.
- `Testing.replace` takes a fake of the original's shape: the same result, key, params, and operations, and a handle that serves where the original's does. A fake that declares dependencies throws `TypeError`; one that declares a live body runs it.
- An original that declares dependencies takes no `Testing.replace` fake, and the type check says so: a fake takes none, and the original's handle types `dependencies` as holding a view for each. Replace the nodes it depends on that declare none, or provide the service its body reads. `Testing.ready` still takes it, and its instance holds no view either: a test that reads `dependencies` through that handle finds nothing.
- A fake typed as a union fits only when every member does, and so does a union of originals. A function that wraps `Testing.replace` states the same constraint: `fake: Fake & Frond.ReplacementFits<Original, Fake>`, with both types extending `Frond.Replaceable`.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that starts the runtime, and move time with `TestClock.adjust`: work waiting on that clock holds `Testing.settle` until time moves.
- `Frond.Runtime.start` takes `replace` too, for a demo or offline mode. App code makes each `Replacement` with `Frond.Runtime.replace`, the same function as `Testing.replace`, so it imports nothing from `@frondruntime/core/testing` ([Lifetime and cleanup](../failures/lifetime.md)).
- Pass a `TestRuntime` to `FrondProvider` ([React](../react/react.md)) to render against it. The test still disposes the runtime, after unmounting the tree.

## Answers

| Call | Answers |
| --- | --- |
| `Testing.start(options)` | An Effect answering a `TestRuntime`. `options` is a `TestingOptions`: its `replace` lists each class at most once. |
| `Testing.ready(Original, make)` | A `Replacement`. `make` takes a `ReadyContext` (`key`, first `params`, `realm`); make boxes in that realm. |
| `Testing.replace(Original, Fake)` | A `Replacement`. Handles, dependents, and `DependencyFailed` keep naming the original. |
| `Testing.settle(runtime)` | An Effect that answers when no job waits and every acquire, call, close, and workflow run has ended. A live body never holds it. |
| `runtime.collected` | The runtime events delivered so far; `runtime.reported`, the failure reports. |
| `runtime.awaitEvent(predicate)` | An Effect answering the first collected event the predicate accepts, waiting if none has arrived. It never answers once the runtime has stopped without one. |

## See also

- [React](../react/react.md): `FrondProvider` and `useNode`
- [Reports and observability](observability.md): the events and reports a test collects
- [Devtools](devtools.md): attaching in development
