---
title: Operations
description: Read when a node needs a change that does I/O, to write boxes so they land together and to choose what a second call does.
---

## Example

`Room` and `Chat` come from [Start](../start/index.md). `join` writes `$joined` and `$viewers` in one `context.update`, and `send` appends a message to `$messages`. A second `join` while one runs shares its answer, and a second `send` queues behind the first.

<!-- region start.ts#room -->

<!-- region start.ts#chat -->

A component handler or any code outside Effect runs a call with `Frond.runEffect`, which answers an `Outcome` and ends the call with `Aborted` when its signal aborts.

<!-- region operations.ts#host -->

## Rules

- Write a result's boxes with `context.update` so they land together before the caller hears success and roll back on failure, timeout, interruption, supersession or the end of the incarnation.
- Compute each write from the recipe's `read` because the recipe runs when called and again at commit, over the confirmed values then and the call's own earlier writes.
- A write through `Realm.update` outside `context.update` shows at once and stays after a failed call. Use it for progress a reader should see, and for UI state such as a draft, from a method of the node class.
- A body names its own class in `context.self<Room>()`, because the call answers the body's own instance whatever class it names, and another class of the same shape compiles.
- A call ends and writes nothing once its last caller leaves, such as by an aborted `signal`, so a save that must finish takes no signal tied to a closing screen.
- A node runs one call at a time across all its operations. Admission compares only calls of one operation name, so `send` never supersedes `join`.
- An operation that calls a dependency's operation gets the same `ReadError` a handle's caller gets: a declared failure as `Failed`, a defect as a `Defect` value in the error channel, which `Effect.catch` catches. A declared failure it leaves unhandled reaches its own caller as `Failed` whose `failure` is the dependency's `Failed`. A dependency's defect it leaves unhandled does not nest: the caller gets a single `Defect`, not `Failed` wrapping it.
- Admission happens when a call is made, before its body runs, so a `latest` call whose body then fails or refuses its input has already superseded the running call.
- Plain-data input is taken as a frozen copy and matched by its contents. Any other input, such as a `Blob` or a function, reaches the body as given and matches only the same object.

## Answers

| Call | Answers |
| --- | --- |
| `operations` | A field of a node's behavior, `Frond.Node`'s second argument: a record of operations by name. |
| `Frond.Operation(body, options)` | Declares one operation. `body` is a generator taking an `OperationContext` and at most one input. `options` needs `admission` and `timeout` (`"unbounded"` for none); `optimistic: true` shows the body's writes while it runs ([Optimistic operations](optimistic.md)); `defects: "opaque"` keeps a defect's text out of every outlet ([Observability](../tools/observability.md)). |
| `OperationContext` | What a body is handed: `result`, `key`, `dependencies`, `params`, `realm`, `update`, `publish` ([Live work](live.md)), `validity` ([Validity](validity.md)), and `self<Room>()`, the node's instance typed as its class, for its members. |
| `context.update(recipe)` | Adds the writes of `recipe(read, write)` to this call's stage and returns nothing. |
| `Admission` `"queue"` | A later call waits its turn. |
| `Admission` `"reject"` | A later call is refused while a call of its name runs or waits. It answers `Interrupted` with reason `Rejected`. |
| `Admission` `"join"` | A later call with the same input joins the call of its name, running or queued, and shares its answer. Another input queues. |
| `Admission` `"latest"` | A later call supersedes the calls of its name, aborting the running body's signal. They answer `Interrupted` with reason `Superseded`. The same input as the newest call joins it. |
| `handle.operations` | One function per operation, taking its input and answering an Effect of its output. A call on an `Idle` node acquires first; on a failed node it answers the failure. |
| `handle.busy` | A Sorus computed boolean, true through an acquire and from a call's or refresh's admission until it settles. |
| `Frond.runEffect(effect, { signal })` | Runs an Effect of a handle to a promise of its `Outcome`. The promise never rejects. |
| `OperationInput<Node, "name">`, `OperationOutput<Node, "name">` | The input and output types of a node class's operation. |
| `OperationsOf<Node>` | The type of a node class's `handle.operations`, one function per operation, for code that takes them apart from the handle. |

## See also

- [Choosing the body](choosing.md): an operation, a refresh, a live body, or a workflow
- [Optimistic operations](optimistic.md): showing a change before the server confirms it
- [Failures](../failures/failures.md): what a failed call answers
- [Validity](validity.md): marking a value stale or current from a call
- [Params and refresh](../nodes/refresh.md): a refresh runs in the same lane
- [Lifetime and cleanup](../failures/lifetime.md): the scope a call body runs in
- [Error catalogue](../reference/errors.md#interruption-reasons): every interruption reason
