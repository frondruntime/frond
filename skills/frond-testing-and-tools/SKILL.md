---
name: frond-testing-and-tools
description: "Use when testing code on Frond or watching it run: Testing.start, Testing.replace, Testing.ready, the test clock, reporters and sinks, runtime.events, runtime.inspect, devtools, and the frond-hub MCP tools an agent reads a running app with. For failures use frond-failures-and-cleanup."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond testing, reports, and devtools

Tests and observes a runtime: test runtimes with fakes and a test clock, reports and events, and the devtools an agent attaches in development.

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

3. **Write a result's boxes with `context.update`.** Its writes land
   together once the body succeeds, before the caller is answered; a body
   that fails, times out, or is interrupted lands none of them. The recipe
   runs when called and again as the writes land, so keep it a function of
   its `read`.

## Rules

14. **Reports carry no key, params, input, or result, and events only
    the key's text; reporters see only reported failures.**
    - Events carry ids, declared names, and the key's text as `keyText`,
      never params, input, results, or messages; spans carry no key.
      A key cannot hold a `Frond.Sensitive`, so key a node by an opaque
      id, never a secret or personal data.
      `runtime.inspect()` carries the app's values and stays inside the
      process.
    - A reporter receives `report`-class reports only; a `silent` failure
      builds none.
    - A report carries its errors' messages, and `toError` prints the head
      one, which may quote input. Pass `scrub` before sending them on.
    - `stop` does not wait for sinks and reporters: hand each event to a
      buffer the app owns, and flush it after `stop` returns.

15. **Devtools attach in local builds only.**
    - Nothing checks the environment, the names carry the warning, and
      snapshots hold keys, params, values, and failures. `Frond.Sensitive`
      values encode as `"<redacted>"`.
    - Actions run only on node classes passed in `actions.nodes`; without
      it every action is refused. Create the tap before the runtime.
    - An agent reads a running app through the hub's tools: `list_runtimes`
      for the `runtimeId`, `read_state` for each `node` and `keyText`, then
      `read_node`, `read_events`, or `search_log`; `call_operation`,
      `refresh`, `invalidate`, `retry`, and `evict` act on it.

### In a test

- `Testing.start({ replace })` starts a runtime for one test; hold it with
  `await using` (TypeScript 5.2 or later, or a Babel plugin), so `stop`
  runs even when an assertion throws.
- `Testing.ready(Original, make)` fakes a node ready with the value `make`
  answers; `Testing.replace(Original, Fake)` runs a fake of the original's
  shape. A fake declares no dependencies; a `ready` fake runs no live
  body, and a `replace` fake runs the live body it declares.
- One fake stands in for everything under the original: none of the nodes it
  depends on is made. Reading another node's dependencies from outside is an
  antipattern, and on a replaced node it throws a `TypeError`.
- `Frond.Runtime.start` takes `replace` as `Testing.start` does, for a demo
  or offline mode; `Frond.Runtime.replace(Original, Fake)` makes its
  values, the same function as `Testing.replace`.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that
  starts the runtime, and move time with `TestClock.adjust` to reach a
  timeout. `Testing.settle(runtime)` waits until no work is left.
- Assert on `_tag` and on the outcome, not on a message. A failed read is
  `await Effect.runPromise(Effect.flip(handle.read))`.

## Examples

### Testing

`Testing.start` makes a runtime for one test. `Testing.ready` replaces `Room` with a value the test makes; `join` still runs against it.

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Room } from "./start";

test("a ready Room keeps its join operation", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({
      replace: [
        Testing.ready(Room, ({ key, realm }) => ({
          title: `Test ${key.roomId}`,
          $joined: Box.make(realm, false),
          $viewers: Box.make(realm, 0),
        })),
      ],
    })
  );
  const room = runtime.handle(Room, { roomId: "general" });
  const { result } = await Effect.runPromise(room.read);
  await Effect.runPromise(room.operations.join());
  expect(Realm.untracked(runtime.realm, (read) => read(result.$viewers))).toBe(1);
});
```

`Testing.replace` runs a fake class in a node's place, and one fake stands in for the whole subgraph under it. `Directory` declares `Transport`, which declares `Session` ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)). With `Directory` replaced, neither is made and their setup is not needed. The events carry the original name.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Directory } from "./dependencies";

class OfflineDirectory extends Frond.Node(
  {
    name: "OfflineDirectory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<string>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $rooms: Box.make<ReadonlyArray<string>>(context.realm, ["general"]),
        });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// No name store and no socket is provided: nothing under `Directory` is made.
test("one fake stands in for Directory and everything under it", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Directory, OfflineDirectory)] })
  );

  const directory = await Effect.runPromise(runtime.handle(Directory).read);
  expect(Realm.untracked(runtime.realm, (read) => read(directory.result.$rooms))).toEqual([
    "general",
  ]);
  await Effect.runPromise(Testing.settle(runtime));
  expect(
    runtime.collected.flatMap((event) => (event._tag === "AcquireStarted" ? [event.node] : []))
  ).toEqual(["Directory"]);
  expect(() => directory.dependencies.transport).toThrow(
    "Directory was replaced by OfflineDirectory"
  );
});
```

`Effect.flip` turns a failed read into the value the test asserts on.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { type Socket } from "./cleanup";

class Offline extends Frond.Node(
  { name: "Offline", key: Frond.Key.singleton(), result: Frond.Result.type<Socket>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.fail("offline" as const);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

test("a failed read is a value", async () => {
  await using runtime = await Effect.runPromise(Testing.start({}));

  const error = await Effect.runPromise(Effect.flip(runtime.handle(Offline).read));
  expect(error).toMatchObject({ _tag: "Failed", failure: "offline" });
});
```

### Devtools

The app attaches its runtime to a local hub over a WebSocket. The hub is an MCP server that an agent's client launches as the `frond-hub` command, and the attachment offers only the node classes in `actions.nodes`.

```json
{ "mcpServers": { "frond": { "command": "frond-hub" } } }
```

```ts
import {
  type AnyNodeClass,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  type AttachOptions,
  Protocol,
} from "@frondruntime/devtools";

export function attachLocalChat(
  runtime: Parameters<typeof ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED>[0],
  realm: NonNullable<AttachOptions["realm"]>,
  nodes: ReadonlyArray<AnyNodeClass> = []
) {
  return ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "chat",
    realm,
    actions: { nodes },
  });
}
```

A tap collects failure reports and log lines made before the attachment connects.

```ts
import { Frond } from "@frondruntime/core";
import {
  type AttachOptions,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
} from "@frondruntime/devtools";
import { Effect, Logger } from "effect";

export function startWithTap(realm: NonNullable<AttachOptions["realm"]>) {
  const tap = DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED();
  // The tap's reporter takes failure reports; its logger takes log lines.
  const start = Frond.Runtime.start({
    realm,
    reporters: [tap.reporter],
    closeTimeout: "5 seconds",
  }).pipe(Effect.provide(Logger.layer([tap.logger], { mergeWithExisting: true })));
  return { tap, start };
}
```

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [testing.md](references/testing.md) | Read when writing a test for nodes: starting a test runtime, standing a fake in for a node class, moving time, and waiting for work to end. |
| [observability.md](references/observability.md) | Read when a runtime's work and failures must reach a log, a tracker, or a tool, or when a running graph must be inspected. |
| [devtools.md](references/devtools.md) | Read when an agent should inspect or act on a running development runtime, or when a test or script runs a hub. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
