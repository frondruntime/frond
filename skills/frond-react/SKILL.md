---
name: frond-react
description: "Use when a React component works with Frond (@frondruntime/react): FrondProvider, useNode, useNodes, useNodeRead, useHandle, Preload, Suspense, an error boundary that retries through handleOf, and a Sorus Form submitting via an operation. For declaring the nodes a component reads use frond-nodes."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond in React components

Shows nodes in React: the provider the host hands its runtime to, the hooks that read and act on nodes, and the boundaries the app owns.

## Every skill assumes

For an agent writing an application on Frond, a runtime of nodes that load,
hold, and change state, built on Effect and on Sorus (`@frondruntime/sorus`),
whose realm and boxes hold every value a node shows. Import the namespace
with `import { Frond } from "@frondruntime/core"`: every call of core is a
member of it, such as `Frond.Runtime.start` and `Frond.Key.structure`. Test
runtimes come from `@frondruntime/core/testing` as `Testing`, and the hooks
from `@frondruntime/react`. The full documentation is at
<https://frondruntime.dev/docs/start>; this page is what to keep in mind
while writing code.

1. **Start one runtime per host, with the host's Sorus realm.**
   `Frond.Runtime.start({ realm, closeTimeout })` once; every box a node
   makes belongs to that realm, so a box read through another realm throws.
   Make a result's boxes with `context.realm` in the acquire, and name each
   box or computed value in a result with a leading `$`, as `$messages`.
   A body reads the host only through a `Context.Reference` provided around
   `Frond.Runtime.start`; any other service, a `Context.Service` included,
   fails to compile: declare it as a `Context.Reference`. Its default,
   shared by every runtime in the process, holds no state: a stateless
   production value or a throw naming it.

2. **Every acquire, refresh, and operation names its own `timeout`.** A
   positive finite duration or `"unbounded"`; none is inherited, and a
   missing one does not compile. A live body and a workflow name none:
   bound a step with `Frond.timeout(effect, duration)`, never
   `Effect.timeout`, which fails with no `TimedOut`. The runtime names a
   `closeTimeout` the same way, and an acquire's options may name its own
   in its place.

3. **An operation writes in `Frond.Journal.stage((stage) => section)`,
   through `Frond.Journal.update(stage, recipe)`.** The stage lands as its
   section succeeds and stays; a section that fails or is interrupted
   lands none of it. One stage per server change. A refresh writes with
   `context.update`. Keep a recipe a function of its `read`: it runs again.

## Rules

13. **The host owns the runtime and the boundaries; the tree receives
    them.**
    - The host starts and stops the runtime and hands it to
      `FrondProvider`; every hook throws without a provider above.
    - The app owns React's `Suspense` for loading and an error boundary
      for what hooks throw. Frond ships neither. A boundary takes the
      node from `handleOf(error)`, runs its `retry`, then resets.
    - On a hot reload, hand the provider the new runtime before stopping
      the old one.
    - Keys and params compare by their text, so an inline key or params
      object needs no memoization. Keep the names and their order in a
      `useNodes` map stable across renders; a list may change.
    - A refresh's failure is not thrown: read `handle.refreshState` to
      show it.

### In a component

- `useNode(Node, key?, params?)` answers the instance, whose value is
  `.result`; it suspends until `Ready` and throws a failed node. After the
  node class come the key, then the params or `Frond.Params.keep`; a node
  with params and no key takes `Frond.Key.none` in the key's place.
- `useNodes({ name: [Node, key?, params?] })` starts every read in one
  render and answers a map; a list of entries answers a list in its order,
  for a parent reading the nodes of its rows. `useNodeRead` answers the
  `Frond.State` without suspending, for a component that shows loading and
  failure itself.
- `useHandle(Node, key?)` answers the handle and watches nothing: pass a
  piece of it to Sorus React's `useValue` to watch it. Call an operation
  from a handler with `Frond.runEffect(handle.operations.send(text))`,
  which never rejects.

## Examples

### React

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

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [react.md](references/react.md) | Read when a component reads nodes, acts on a handle, preloads layers, or retries a failed node from an error boundary. |
| [forms.md](references/forms.md) | Read when a Sorus Form submits through a Frond operation, to show the operation's failure on a field and keep defects and interruptions apart. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-testing-and-tools`: a test with a test runtime and fakes, or reports and events read in code.
- `frond-hub`: seeing and driving the running app through the hub while building it or in an end-to-end run.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
