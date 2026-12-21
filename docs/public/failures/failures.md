---
title: Failures
description: Read when an acquire or a call can fail or hang. How a failure stands until a retry, how a failure is classified for its report, and how every body names a timeout.
---

## Example

`Session` ([Dependencies](../nodes/dependencies.md)) fails `SignedOut` while no name is kept, a failure the app expects. The screen reads it with `useNodeRead` and shows the sign-in form, which runs the `SignIn` workflow ([Workflows](../work/workflows.md)).

<!-- region account.tsx#screen -->

`Outbox.send` fails with `Undelivered`, whose class classifies it.

<!-- region failures.ts#outbox -->

## Rules

- A failed acquire stands. Reads, calls, and dependent acquires answer the same failure and start no attempt, so a cause that has cleared goes unnoticed until a retry or an evict.
- `handle.retry` starts a new attempt and answers once it is stepped. The next read waits for the attempt and answers its result.
- Retry the dependent when it failed with `DependencyFailed`: the retry goes to its deepest failed dependencies, and their cascade returns the dependents to `Idle`.
- Retry transient failures inside the acquire body with `Effect.retry`, as `Profile` does ([Nodes and handles](../nodes/nodes.md)), so the node fails only when the retries do. The acquire's timeout bounds all attempts together.
- An app's error extends `Frond.Failure.Tagged`, or `SchemaTagged` for a Schema error, so its classification cannot be forgotten. `Frond.Failure.classify` is for an error the app does not own. A defect always reports.
- Put `Frond.Failure.classify` around the complete `Effect.retry`: `Frond.Failure.classify(Effect.retry(work, policy), entries)`. A retry gives up with a fresh cause, so a wrap inside it is lost and the failure reads its class's own classification, else `unknown` and `report`. The same holds for a `catch` that fails again with the error it caught: put the wrap outside it.
- Every acquire, refresh, and operation declares its own `timeout`: a positive finite duration or `"unbounded"`. None is inherited, and a missing one does not compile.
- A timeout counts the body's own run: an acquire's starts once its dependencies are read, a call's once the lane runs it. Past it the body is interrupted, its cleanup runs, and the work fails with `TimedOut`.

## Answers

| Call | Answers |
| --- | --- |
| `Outcome<A, E>` | How work ended: `Success`, `Failure` with a declared error, `Defect` with what it died of, or `Interrupted` with its reason. `Frond.runEffect` ([Operations](../work/operations.md)) resolves to one and never rejects. |
| `ReadError<E>` | The error of a read, call, or refresh on the Effect face: `Failed` with `failure`, `Defect` with `defect`, or `Interrupted` with `reason`. |
| `Frond.Outcome.getOrThrow(outcome)` | The value of a `Success`. Any other outcome throws a `FrondError` carrying `outcome`, with the failure or defect as `cause`. |
| `Frond.Outcome.all(outcomes)` | Takes a tuple, an iterable, or a string-keyed record. Answers the first outcome that is not `Success`, or a `Success` of the values in the same shape. |
| `handle.retry` | An Effect that retries a failed node. Does nothing to a node that has not failed, or once `stop` begins. While the failed attempt still closes, the new one starts as that close ends, and the node reads `Idle` and `busy` until then. |
| `Frond.Failure.Tagged(tag)<Fields>(entry)` | A tagged error class whose `entry` is `{ recovery, report, fields?, group? }` or a function of the failure answering one. `recovery` is `retry`, `terminal`, `none`, or `unknown`; `report` is `report`, `expected`, or `silent`. What a report keeps: [Observability](../tools/observability.md). |
| `Frond.Failure.SchemaTagged<Self>()(tag, fields, entry)` | The same for an Effect Schema error: `fields` are its schema fields, and a function `entry` reads the decoded fields. |
| `Frond.Failure.classify(effect, entries)` | `effect`, its failures classified by `{ [tag]: entry, default? }`: a tag entry wins over the class's, `default` only applies below it. With neither, a failure reads `unknown` and `report`. |
| `Frond.Failure.classification` | The method a class that cannot extend the bases defines, answering its entry. |
| `Frond.timeout(effect, duration)` | Bounds one step of a body: past `duration` it is interrupted and fails with `TimedOut`. A live body and a workflow declare no timeout and bound their steps this way. A `duration` that is not positive and finite dies with a `RangeError`. |
| `TimedOut` | A tagged failure whose `timeout` holds the declared duration, classified `retry` and `report`. A read answers `Failed` with it, and `runEffect` a `Failure` outcome. |
| `Timeout` | A `Bound`, a finite Effect duration, or `"unbounded"`. |

## With Effect

A read, call, or refresh fails with `ReadError`, and `Effect.retry` acts on a body's declared failure. Use `Frond.timeout` in a body, not `Effect.timeout`: only `Frond.timeout` fails with `TimedOut`, which a wrap can classify. See [Operations](../work/operations.md).

## See also

- [Operations](../work/operations.md): what a failed call answers
- [Dependencies](../nodes/dependencies.md): `DependencyFailed`
- [Observability](../tools/observability.md): where a report goes
- [Errors](../reference/errors.md): every failure tag
