---
title: Choosing the body
description: Read before writing code that loads, changes, or keeps up a node's state, to pick between an operation, a refresh, a live body, and a workflow.
---

## Example

`Nickname` is the name a person shows in rooms. Saving a new one is one server call that changes
one node: the node's `rename` operation. The draft being typed is UI state, written at once by
`setDraft` ([Operations](./operations.md)).

<!-- region choosing.ts#nickname -->

## Rules

- Write every change to one node's state as its operation, one server call included, because only an operation lands its writes together, lands none on failure, and runs under its admission and timeout.
- Use a workflow ([Workflows](./workflows.md)) only for ordered steps over several nodes whose landed steps `recover` must put right, because a runtime runs one workflow at a time, so a workflow per change holds the rest.
- Load a held value again with a `refresh` ([Params and refresh](../nodes/refresh.md)) and its validity ([Validity](./validity.md)), never an operation that loads again, because only a refresh lands new params and a stale read starts only a refresh.
- Keep a poll, a socket, or a feed in the live body ([Live work and channels](./live.md)), never in an operation that loops, because a node runs one call at a time and the loop holds every other call.

## See also

- [Workflows](./workflows.md): steps over several nodes, and `recover`
- [Live work and channels](./live.md): work that runs while a node is ready
