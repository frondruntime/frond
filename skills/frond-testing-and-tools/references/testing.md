# Testing

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/tools/testing.md.

Sections: Example, A failed read, Rules, Answers, See also.

## Example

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
});
```

## A failed read

`Effect.flip` turns a failed read into the value the test asserts on.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import type { Socket } from "./cleanup";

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

## Rules

- Hold the runtime with `await using`, so `stop` runs even when an assertion throws; `await using` needs TypeScript 5.2 or later, or a Babel plugin. `stop` dies with an `AggregateError` when the scheduler reported defects.
- A `Testing.ready` fake makes one result per incarnation and keeps the original's operations, run against that result. It reads no dependencies and runs no live body; its refresh does nothing.
- `Testing.replace` takes a fake of the original's shape: the same result, key, params, and operations, and a handle that serves where the original's does. A fake that declares dependencies throws `TypeError`; one that declares a live body runs it.
- A fake takes no dependencies, whatever the original declares: the runtime makes none of the nodes under it, so their acquires and live bodies never run. A `Testing.ready` fake is the same.
- Reading another node's dependencies from outside, through `handle.read`'s instance or a view's `node`, is a compile error, since `dependencies` is protected ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)). Code that reaches it past the type check, such as plain JavaScript, gets a refusal: on a replaced node whose original declares dependencies, `instance.dependencies` still answers a record, and reading any string key from it throws a `TypeError` naming the original, the fake, and the name: `frond: Directory was replaced by OfflineDirectory; a fake has no dependencies, so transport cannot be read`. A kept operation of a `ready` fake that reads `context.dependencies` dies with the same error.
- That record refuses to be listed too, so no copy of it comes out empty: spreading it, `Object.keys`, `Object.entries`, `Object.assign`, `for...in`, `JSON.stringify` of it, and a matcher such as `toEqual` against another object throw a `TypeError`; `structuredClone` of it fails with the platform's own clone error. Effect compares and hashes it by reference, and devtools shows it as unreadable. A console or `util.inspect` prints it as `{}`, so a log is not proof that a fake has no dependencies. A `replace` fake's own `context.dependencies` is that record. The original's `Frond.Dependencies` declaration never runs for a replaced node.
- The instance itself does not have `dependencies` as its own property, so `Object.keys`, `for...in`, `JSON.stringify`, spread, Effect's `Equal` and `Hash`, and React's development prop diffing work on it. A spread copy, `{ ...instance }`, has no `dependencies`, so reading a name through the copy throws the engine's error for a property of `undefined`, which does not name the replacement. `"dependencies" in instance` answers `false` on a fake, so code that checks with `in` before reading skips the read instead of throwing.
- A replacement of a fake has no effect on the original: `Testing.replace(OfflineDirectory, Other)` changes what `handle(OfflineDirectory)` runs, and `Directory` still runs `OfflineDirectory`, since the graph never names the fake.
- A fake typed as a union fits only when every member does, and so does a union of originals.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that starts the runtime, and move time with `TestClock.adjust`: work waiting on that clock holds `Testing.settle` until time moves.
- `Frond.Runtime.start` takes `replace` too, for a demo or offline mode. App code makes each entry of `replace` with `Frond.Runtime.replace`, the same function as `Testing.replace`, so it imports nothing from `@frondruntime/core/testing` ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)).
- Pass a `TestRuntime` to `FrondProvider` ([React](https://frondruntime.dev/docs/react/react)) to render against it. The test still disposes the runtime, after unmounting the tree.

## Answers

| Call | Answers |
| --- | --- |
| `Testing.start(options)` | An Effect answering a `TestRuntime`. `options` is a `TestingOptions`: its `replace` lists each class at most once. |
| `Testing.ready(Original, make)` | A `Replacement`. `make` takes a `ReadyContext` (`key`, first `params`, `realm`); make boxes in that realm. |
| `Testing.replace(Original, Fake)` | A `Replacement`. Handles, dependents, and `DependencyFailed` keep naming the original. |
| `Testing.settle(runtime)` | An Effect that answers when no job waits and every acquire, call, close, and workflow run has ended. A live body never holds it. |
| `runtime.collected` | The runtime events delivered so far; `runtime.reported`, the failure reports. |
| `runtime.awaitEvent(predicate)` | An Effect answering the first collected event the predicate accepts, waiting if none has arrived. It never answers once the runtime has stopped without one. |

## See also

- [React](https://frondruntime.dev/docs/react/react): `FrondProvider` and `useNode`
- [Reports and observability](observability.md): the events and reports a test collects
- [Devtools](devtools.md): attaching in development
