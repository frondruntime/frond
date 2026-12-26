# React

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/react/react.md.

Sections: Example, Rules, Answers, See also.

## Example

`FrondProvider` hands a runtime the host started to the tree. `useNode` reads one node, `useNodes`
reads several side by side, `useNodeRead` answers the state so a component draws its own loading and
failure, and `useHandle` gives a click handler the node's handle. A handler runs an operation through
`Frond.runEffect` ([Operations](https://frondruntime.dev/docs/work/operations)).

```tsx
import { Frond } from "@frondruntime/core";
import { FrondProvider, useHandle, useNode, useNodeRead, useNodes } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Suspense } from "react";
import { Profile } from "./nodes";
import { Chat, Room } from "./start";

function Header({ roomId }: { readonly roomId: string }) {
  const room = useNode(Room, { roomId });
  return <h1>{room.result.title}</h1>;
}

function Messages({ roomId }: { readonly roomId: string }) {
  const { room, chat } = useNodes({ room: [Room, { roomId }], chat: [Chat, { roomId }] });
  const viewers = useValue(room.result.$viewers);
  const messages = useValue(chat.result.$messages);
  return (
    <p>
      {viewers} viewers, {messages.length} messages
    </p>
  );
}

function Author({ userId }: { readonly userId: string }) {
  const state = useNodeRead(Profile, { userId });
  switch (state._tag) {
    case "Idle":
    case "Pending":
      return <p>Loading</p>;
    case "Ready":
      return <p>{state.value.result.name}</p>;
    case "Failed":
    case "Defect":
      return <p>Could not load the author</p>;
  }
}

function JoinButton({ roomId }: { readonly roomId: string }) {
  const room = useHandle(Room, { roomId });
  return (
    <button type="button" onClick={() => Frond.runEffect(room.operations.join())}>
      Join
    </button>
  );
}

export function RoomScreen({
  runtime,
  roomId,
  userId,
}: {
  readonly runtime: Frond.Runtime;
  readonly roomId: string;
  readonly userId: string;
}) {
  return (
    <FrondProvider runtime={runtime}>
      <Suspense fallback={<p>Loading room</p>}>
        <Header roomId={roomId} />
        <Messages roomId={roomId} />
        <Author userId={userId} />
        <JoinButton roomId={roomId} />
      </Suspense>
    </FrondProvider>
  );
}
```

The fallback of an app's error boundary recovers the node that failed.

```tsx
import { handleOf } from "@frondruntime/react";
import { Effect } from "effect";

export function RetryNode({
  error,
  reset,
}: {
  readonly error: unknown;
  readonly reset: () => void;
}) {
  const handle = handleOf(error);
  if (handle === undefined) {
    return <p>Could not load the room</p>;
  }
  const retry = async () => {
    await Effect.runPromise(handle.retry);
    reset();
  };
  return (
    <button type="button" onClick={retry}>
      Retry
    </button>
  );
}
```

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
  Read `refreshState` ([Params and refresh](https://frondruntime.dev/docs/nodes/refresh)) to show a refresh failure.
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

- [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes): keys, states, and handles
- [Params and refresh](https://frondruntime.dev/docs/nodes/refresh): what params and `refreshState` hold, and a filter screen
- [Operations](https://frondruntime.dev/docs/work/operations): calling an operation from a handler
- [Live work and channels](https://frondruntime.dev/docs/work/live): the channels `usePublish` writes to
- [Testing](https://frondruntime.dev/docs/tools/testing): rendering against a test runtime
