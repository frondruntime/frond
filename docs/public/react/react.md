---
title: React
description: Read when a component reads nodes, acts on a handle, preloads layers, or retries a failed node from an error boundary.
---

## Example

`FrondProvider` hands a runtime the host started to the tree. `useNode` reads one node, `useNodes`
reads several side by side, `useNodeRead` answers the state so a component draws its own loading and
failure, and `useHandle` gives a click handler the node's handle. A handler runs an operation through
`Frond.runEffect` ([Operations](../work/operations.md)).

<!-- region hooks.tsx#screen -->

The fallback of an app's error boundary recovers the node that failed.

<!-- region hooks.tsx#retry -->

## An error boundary

An app's own boundary reads why a node failed with `failureOf`, and reports only what Frond did not throw: the runtime has already handed a node's failure to the app's `Frond.Reporter` by its class, leaving out an `expected` or `silent` one on purpose ([Observability](../tools/observability.md)), so reporting it again from `componentDidCatch` counts one failure twice or reports what the class kept quiet. An app with no reporter listed sees none of these. A `key` on the boundary clears a failure when the params change.

<!-- region hooks.tsx#boundary -->

## Rules

- The host starts and stops the runtime; the tree receives it through `FrondProvider`. `useRuntime`
  and every hook throw without a provider above.
- The app owns its boundaries: React's `Suspense` for loading, an error boundary for what hooks
  throw. Frond ships neither.
- On a hot reload, hand the provider the new runtime before stopping the old one. Stopping first
  answers the mounted tree's reads `Stopped`, which its boundary catches.
- A pending read is shared by handle and runs to an answer even when React discards the render that
  started it. A hidden `Activity` pre-render starts a `useNode` read, so the node is warm when shown;
  `useNodeRead` starts none.
- Keys and params compare by their text, so an inline key or params object with equal data names the
  same instance and needs no memoization.
- A refresh's failure is not thrown, and a `Ready` node keeps rendering its value during a refresh.
  Read `refreshState` ([Params and refresh](../nodes/refresh.md)) to show a refresh failure.
- Never start a read or an operation from a `useEffect`. Reads go through `useNode`, `useNodes`, `useNodeRead`, or `Preload`, which share one read per handle; an operation runs from the event that asked for it, such as a click or a `visibilitychange` listener. An effect runs again under `StrictMode` and on every change of its dependencies, so the work it starts runs twice or in a loop. Evicting a screen's own node when it is left is the exception ([Recipes](../work/recipes.md)).
- In a boundary, `failureOf(error)` answers `Failure` with the node's declared error, `Defect`, or `Interrupted`, and `undefined` for an error Frond did not throw. Report from the boundary only that last kind.
- Read the nodes of a list's rows with one `useNodes` list in the parent, so every row's acquire
  starts in one render. Rows that each call `useNode` under one `Suspense` boundary start one at a
  time.

## Answers

| Call | Answers |
| --- | --- |
| `<FrondProvider runtime>` | Hands `runtime` to the tree below. Requires React 19.2 or later. |
| `useRuntime()` | The nearest provider's runtime, for a handler that needs the runtime itself. |
| `useNode(Node, key?, params?)` | The node's instance, whose value is `.result`. Suspends until `Ready`; throws a `Failed` or `Defect` node, an interrupted read such as `Stopped`, and a refresh that dies. |
| `useNodes({ name: [Node, key?, params?] })`, `useNodes([[Node, key?, params?], ...])` | The instances under the same names for a map, or in the same order for a list. Starts every read in one render, suspends for all, and throws the first failure at once, while an earlier node still acquires. |
| `useNodeRead(Node, key?, params?)` | The node's `Frond.State`, without suspending. Throws only a read answered `Stopped` and a read or refresh that dies. |
| `useHandle(Node, key?)` | The `Frond.Handle`. Starts no read and watches nothing; pass a piece of it to Sorus React's [`useValue`](https://sorus.frondruntime.dev/docs/) to watch it. |
| `<Preload nodes>` | Reads a list of layers in order, each a map or a list as `useNodes` takes, each layer side by side once the layer before is `Ready`, then renders its children. Suspends and throws as `useNodes`. |
| `usePublish(channel)` | A synchronous function that publishes on `channel`, the same function while the runtime and channel stay. |
| `handleOf(error)` | The `ThrownHandle` of the node a hook or `Preload` threw for, or `undefined` for any other error, including `Stopped`. |
| `failureOf(error)` | The outcome a hook, `Preload`, or `Frond.Outcome.getOrThrow` threw: `Failure` with the node's declared error, `Defect` with what it died of, or `Interrupted` with the reason. `undefined` for any other error. |
| `ThrownHandle` | `state`, `read`, `evict`, `retry`, `busy`, and `landedAt` of that node. Run `retry`, then reset the boundary. |

After the node class come the key, when the node declares one, then the params or
`Frond.Params.keep` when it declares params and a refresh. A node with params and no key takes
`Frond.Key.none` in the key's place.

## See also

- [Nodes and handles](../nodes/nodes.md): keys, states, and handles
- [Params and refresh](../nodes/refresh.md): what params and `refreshState` hold, and a filter screen
- [Operations](../work/operations.md): calling an operation from a handler
- [Live work and channels](../work/live.md): the channels `usePublish` writes to
- [Testing](../tools/testing.md): rendering against a test runtime
