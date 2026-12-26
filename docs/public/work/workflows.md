---
title: Workflows
description: Read when work spans several nodes in steps, such as sign-out, or when a step that failed must be put right.
---

## Example

`SignOut` is the chat app's sign-out: it clears the kept name, then evicts `Session` ([Dependencies](../nodes/dependencies.md)), which closes `Transport` and every node that read either. `recover` evicts the session when the program failed before its evict landed.

<!-- region workflows.ts#signOut -->

`SignIn` takes the name as its input, keeps it, and retries `Session`. A host outside Effect runs it with `Frond.runEffect` ([Operations](./operations.md)).

<!-- region workflows.ts#signIn -->

## Handing off from an operation

An operation cannot start a workflow: its body is handed its node, the realm, and its dependencies, never the runtime. When a save must be followed by steps over other nodes, invert it: the workflow calls the operation as its first step, through a handle in `program`, and the screen runs the workflow instead of the operation. The save then lands as a step, so `recover` runs when a later step fails and can put the save right.

A save that also stands alone stays an operation, and the screen calls it directly; only the flow that needs the later steps runs the workflow. Do not chain the two from the screen, the operation and then `runtime.workflow`: a failure between them leaves the save landed with no `recover` to put it right.

## Rules

- A runtime runs one workflow at a time. A run of the same definition and an equal input joins one in flight or queued; others queue in order. Define each workflow once, at module level.
- The runtime owns the run, so a caller that stops waiting, such as an unmounted component, leaves it running. `runtime.stop` interrupts every run without `recover`; callers answer `Interrupted` with reason `Stopped`.
- Each step lands on its own and nothing undoes it. `recover` runs after the program fails or dies, before the next run, and puts right the steps that landed. Its answer is dropped; callers get the program's failure.
- A workflow holds back only other workflows. Reads, refreshes, and node calls, those made from outside it included, run while it does, so a running sign-out workflow does not stop a `send`.
- A workflow has no timeout, and a program that never ends holds every later run. Make each step a call on a handle, whose body declares its timeout, and bound any other step with `Frond.timeout` ([Failures](../failures/failures.md)).
- A program fails only with a `ReadError`, so fail with a failure of its own, `TimedOut` from `Frond.timeout` included, as `Effect.fail<Frond.ReadError<E>>({ _tag: "Failed", failure })`, typed so callers read `E`.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Workflow.define(spec)` | A `Workflow`. `spec` is a `WorkflowSpec`: a code identifier `name`, `program(runtime, input)`, and `recover(cause, runtime, input)`, all required. The input is the program's second parameter. |
| `runtime.workflow(definition, input?)` | An Effect answering the program's value, or its failure as a `ReadError`. Takes the input when the program does. Inputs compare as an operation's `join` compares them, and never reach events or reports. |

## See also

- [Operations](./operations.md): the steps a program calls
- [Choosing the body](./choosing.md): when a change is an operation instead
- [Failures](../failures/failures.md): timeouts and typed failures
- [Observability](../tools/observability.md): `WorkflowEnded` and its `recover` end
