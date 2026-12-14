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

- Write a result's boxes with `context.update`. Its writes land together once the body succeeds, before the caller is answered, so a reader never sees `$joined` without `$viewers`.
- A call that fails, times out, is interrupted or superseded, or whose incarnation ends lands none of its `context.update` writes. The boxes stay as the call found them.
- A `context.update` recipe runs when called and again as the stage lands, over the realm's values then. Keep it a function of its `read`: a value captured outside it is stale by landing.
- Declare `optimistic: true` to show the body's `context.update` writes while it runs, as an optimistic change: write before the first request, and they land if the call succeeds or are taken back if it ends any other way.
- A write through `Realm.update` outside `context.update` shows at once and stays after a failed call. Use it for progress a reader should see, and for UI state such as a draft, from a method of the node class.
- A body names its own class in `context.self<Room>()`, because the call answers the body's own instance whatever class it names, and another class of the same shape compiles.
- A node runs one call at a time across all its operations. Admission compares only calls of one operation name, so `send` never supersedes `join`.
- Plain-data input is taken as a frozen copy and matched by its contents. Any other input, such as a `Blob` or a function, reaches the body as given and matches only the same object.

## Answers

| Call | Answers |
| --- | --- |
| `operations` | A field of a node's behavior, `Frond.Node`'s second argument: a record of operations by name. |
| `Frond.Operation(body, options)` | Declares one operation. `body` is a generator taking an `OperationContext` and at most one input. `options` needs `admission` and `timeout` (`"unbounded"` for none); `optimistic: true` shows the body's staged writes while it runs. |
| `OperationContext` | What a body is handed: `result`, `key`, `dependencies`, `params`, `realm`, `update`, `publish` ([Live work](live.md)), `validity` ([Validity](validity.md)), and `self<Room>()`, the node's instance typed as its class, for its members. |
| `context.update(recipe)` | Stages the writes `recipe(read, write)` makes and returns nothing. Another call adds to the same stage. `read` answers the realm's values under this call's earlier writes, never another call's optimistic writes. |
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

- [Failures](../failures/failures.md): what a failed call answers
- [Validity](validity.md): marking a value stale or current from a call
- [Params and refresh](../nodes/refresh.md): a refresh runs in the same lane
- [Lifetime and cleanup](../failures/lifetime.md): the scope a call body runs in
- [Error catalogue](../reference/errors.md#interruption-reasons): every interruption reason
