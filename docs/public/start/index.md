---
title: Start
description: Read first, to declare a node, start a runtime, call an operation, and find the page that owns each call.
---

## Example

The chat app has two nodes. `Room` loads a title and holds two Sorus boxes, `$joined` and `$viewers`;
its `join` operation writes both. `Chat` holds the room's messages; its `send` operation appends
one.

<!-- region start.ts#room -->

<!-- region start.ts#chat -->

The host starts the runtime once with its realm, takes a handle for each node, reads `Room`, calls
`join` and `send`, and stops the runtime.

<!-- region start.ts#run -->

## Rules

- Install `@frondruntime/core@next` with its peer dependencies `@frondruntime/sorus@next`,
  `@frondruntime/sorus-effect@next`, and `effect`; React adds `@frondruntime/react@next`,
  `@frondruntime/sorus-react@next`, and `react`. The 1.0 beta of Frond and of Sorus is under npm's
  `next` tag, and a bare name installs an older line.
- The Sorus packages are pinned to the exact version core lists, so one copy of Sorus serves Frond and the app.
- Start one runtime per host with the host's Sorus realm. Every box a node makes belongs to that
  realm, so a box read elsewhere throws.
- Make a result's boxes with `context.realm`, and write them in an operation through a journal stage,
  `Frond.Journal.stage` and `Frond.Journal.update`. [Operations](../work/operations.md) says when the writes land.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Runtime.start({ realm, closeTimeout })` | Starts the runtime ([Lifetime and cleanup](../failures/lifetime.md)). |
| `runtime.stop` | Ends every node ([Lifetime and cleanup](../failures/lifetime.md)). |
| `runtime.handle(Room, key)` | A handle to one instance ([Nodes and handles](../nodes/nodes.md)). |
| `handle.read` | The instance, whose `result` holds the boxes ([Nodes and handles](../nodes/nodes.md)). |
| `handle.operations.send(text)` | Runs an operation in the node's lane ([Operations](../work/operations.md)). |
| `useNode(Room, key)` | The node's value in a component, suspending while it loads ([React](../react/react.md)). |
| `Testing.start()` | A runtime for one test ([Testing](../tools/testing.md)). |

## See also

- [Why Frond](why.md): why work has a scope and writes land together
- [Developing with an agent](agent.md): let a coding agent see and drive the running app
- [Nodes and handles](../nodes/nodes.md): keys and states
- [Failures](../failures/failures.md): a failed read
