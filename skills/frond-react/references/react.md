# React

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/react/react.md.

Sections: Example, An error boundary, Rules, Answers, See also.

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

## An error boundary

An app's own boundary reads why a node failed with `failureOf`, and reports only what Frond did not throw: the runtime has already handed a node's failure to the app's `Frond.Reporter` by its class, leaving out an `expected` or `silent` one on purpose ([Observability](https://frondruntime.dev/docs/tools/observability)), so reporting it again from `componentDidCatch` counts one failure twice or reports what the class kept quiet. An app with no reporter listed sees none of these. A `key` on the boundary clears a failure when the params change.

```tsx
import { failureOf, useNode } from "@frondruntime/react";
import { Predicate } from "effect";
import { Component, type ReactNode, Suspense } from "react";
import { Profile } from "./nodes";

// What the fallback says, read from the failure the node declared.
export const messageOf = (error: unknown): string => {
  const failure = failureOf(error);
  switch (failure?._tag) {
    case "Failure":
      return Predicate.isTagged(failure.error, "ProfileUnavailable")
        ? "The profile is unavailable right now"
        : "Could not load the profile";
    case "Interrupted":
      return failure.reason === "Stopped" ? "The app is closing" : "Loading stopped, try again";
    default:
      return "Something went wrong";
  }
};

// The runtime hands what a node failed or died with to the app's reporters, by its class: a failure
// classed `expected` or `silent` is left out on purpose. So the boundary reports only an error Frond
// did not throw, such as a bug in a component's render.
export const reportable = (error: unknown): boolean => failureOf(error) === undefined;

export class ProfileBoundary extends Component<
  { readonly report: (error: unknown) => void; readonly children: ReactNode },
  { readonly error: unknown; readonly failed: boolean }
> {
  override state = { error: undefined, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown) {
    if (reportable(error)) this.props.report(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <p>{messageOf(this.state.error)}</p>
        <RetryNode
          error={this.state.error}
          reset={() => this.setState({ error: undefined, failed: false })}
        />
      </>
    );
  }
}

// A new `key` starts a fresh boundary, so a failure on one user does not stay up for the next.
export function AuthorCard(props: {
  readonly userId: string;
  readonly report: (error: unknown) => void;
}) {
  return (
    <ProfileBoundary key={props.userId} report={props.report}>
      <Suspense fallback={<p>Loading</p>}>
        <AuthorName userId={props.userId} />
      </Suspense>
    </ProfileBoundary>
  );
}

function AuthorName({ userId }: { readonly userId: string }) {
  return <p>{useNode(Profile, { userId }).result.name}</p>;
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
- Never start a read or an operation from a `useEffect`. Reads go through `useNode`, `useNodes`, `useNodeRead`, or `Preload`, which share one read per handle; an operation runs from the event that asked for it, such as a click or a `visibilitychange` listener. An effect runs again under `StrictMode` and on every change of its dependencies, so the work it starts runs twice or in a loop. Evicting a screen's own node when it is left is the exception ([Recipes](https://frondruntime.dev/docs/work/recipes)).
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

- [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes): keys, states, and handles
- [Params and refresh](https://frondruntime.dev/docs/nodes/refresh): what params and `refreshState` hold, and a filter screen
- [Operations](https://frondruntime.dev/docs/work/operations): calling an operation from a handler
- [Live work and channels](https://frondruntime.dev/docs/work/live): the channels `usePublish` writes to
- [Testing](https://frondruntime.dev/docs/tools/testing): rendering against a test runtime
