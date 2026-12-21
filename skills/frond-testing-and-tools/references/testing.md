# Testing

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/tools/testing.md.

Sections: Example, Rules, Answers, See also.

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

`Testing.replace` runs a fake class in `Session`'s place, so the name store is never read. The event for the acquire carries the original name.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { Session } from "./session";

class SignedIn extends Frond.Node(
  {
    name: "SignedIn",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ token: Frond.Sensitive.seal("token-test") });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

test("a replacement runs under the original's name", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Session, SignedIn)] })
  );
  const ended = Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "AcquireEnded" && event.node === "Session")
  );

  const { result } = await Effect.runPromise(runtime.handle(Session).read);
  expect(Frond.Sensitive.unseal(result.token)).toBe("token-test");
  expect(await ended).toMatchObject({ _tag: "AcquireEnded", end: "Success" });
});
```

## Rules

- Hold the runtime with `await using`, so `stop` runs even when an assertion throws. `stop` dies with an `AggregateError` when the scheduler reported defects.
- A `Testing.ready` fake makes one result per incarnation and keeps the original's operations, run against that result. It reads no dependencies and runs no live body; its refresh does nothing.
- `Testing.replace` takes a fake of the original's shape: the same result, key, params, and operations, and a handle that serves where the original's does. A fake that declares dependencies throws `TypeError`; one that declares a live body runs it.
- An original that declares dependencies takes no `Testing.replace` fake, and the type check says so: a fake takes none, and the original's handle types `dependencies` as holding a view for each. Replace the nodes it depends on that declare none, or provide the service its body reads. `Testing.ready` still takes it, and its instance holds no view either: a test that reads `dependencies` through that handle finds nothing.
- A fake typed as a union fits only when every member does, and so does a union of originals. A function that wraps `Testing.replace` states the same constraint: `fake: Fake & Frond.ReplacementFits<Original, Fake>`, with both types extending `Frond.Replaceable`.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that starts the runtime, and move time with `TestClock.adjust`: work waiting on that clock holds `Testing.settle` until time moves.
- `Frond.Runtime.start` takes `replace` too, for a demo or offline mode. App code makes each `Replacement` with `Frond.Runtime.replace`, the same function as `Testing.replace`, so it imports nothing from `@frondruntime/core/testing` ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)).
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
