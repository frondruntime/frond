# Validity

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/validity.md.

Sections: Example, A screen shown again, Rules, Answers, See also.

## Example

`Directory` is the room list the home screen shows, read over `Transport` ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)). Its policy is `manual`: after `Room`'s `join` ([Start](https://frondruntime.dev/docs/start)) the app marks the list stale, and the next read serves the held list while a refresh fetches the new one. Mark a value stale where the app learns it changed: in the operation that changed it, through its dependency view of the node that holds the value; in a live body that hears of a change, through a dependency view as well, since a live body has no `validity` of its own, or by writing the news into its own result with `context.update`; or in a screen's effect cleanup when coming back to it should fetch again.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Transport } from "./cleanup";

class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<readonly string[]> }>(),
    resultValidity: { policy: "manual" },
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport } = context.dependencies;
        return yield* Effect.succeed({ $rooms: Box.make(context.realm, transport.result.rooms()) });
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { transport } = context.dependencies;
        context.update((_read, write) => {
          write(context.result.$rooms, transport.result.rooms());
        });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

The test joins a room, marks `Directory` stale, reads, and waits for the refresh to land.

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { OpenSocket } from "./cleanup";
import { memoryNames, Names } from "./session";
import { Room } from "./start";
import { Directory } from "./validity";

test("a stale read answers the held list, and the refresh lands the new one", async () => {
  const rooms = ["general"];
  const open = () => ({ rooms: () => rooms, close: () => {} });
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(OpenSocket, open),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
  const directory = runtime.handle(Directory);
  const held = await Effect.runPromise(directory.read);

  await Effect.runPromise(runtime.handle(Room, { roomId: "garden" }).operations.join());
  rooms.push("garden");
  await Effect.runPromise(directory.validity.invalidate);
  const stale = Realm.untracked(runtime.realm, (read) => read(directory.validity.state));
  expect(stale._tag).toBe("Stale");

  expect(await Effect.runPromise(directory.read)).toBe(held);
  await Effect.runPromise(Testing.settle(runtime));

  const seen = Realm.untracked(runtime.realm, (read) => [
    read(held.result.$rooms),
    read(directory.validity.state),
  ]);
  expect(seen).toEqual([["general", "garden"], { _tag: "Current" }]);
});
```

## A screen shown again

A screen that comes back to the foreground marks the list stale and reads it, and a pull waits for the refresh it asked for. The held rooms stay on screen while either fetches.

```tsx
import { Frond } from "@frondruntime/core";
import { useNode, useRuntime } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { Directory } from "./validity";

// Marks the list stale, then reads it. A watched list starts its refresh at the mark; for one
// nobody watches, the read starts it. Either way the held rooms stay on screen until it lands.
export const showAgain = (runtime: Frond.Runtime) => {
  const directory = runtime.handle(Directory);
  return directory.validity.invalidate.pipe(Effect.andThen(directory.read), Effect.asVoid);
};

// A pull waits for the fetch it asked for, so its spinner stops once the rooms land.
export const pull = (runtime: Frond.Runtime) => runtime.handle(Directory).refresh();

export function RoomList() {
  const runtime = useRuntime();
  const rooms = useValue(useNode(Directory).result.$rooms);
  const [pulling, setPulling] = useState(false);
  useEffect(() => {
    // The effect only listens. The work runs from the event, once each time the page shows.
    const onVisible = () => {
      if (document.visibilityState === "visible") void Frond.runEffect(showAgain(runtime));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [runtime]);
  const onPull = async () => {
    setPulling(true);
    await Frond.runEffect(pull(runtime));
    setPulling(false);
  };
  return (
    <>
      <button type="button" onClick={onPull} disabled={pulling}>
        Refresh
      </button>
      <ul>
        {rooms.map((room) => (
          <li key={room}>{room}</li>
        ))}
      </ul>
    </>
  );
}
```

## Rules

- Declare a `refresh` on every node whose policy is `manual` or `timeBound`. Nothing else loads a stale value again, so a declaration without one fails to compile; an operation's `Frond.Journal.confirm` only marks the value it already holds current.
- A read of a stale value answers the held result at once and starts one refresh; reads during it share that refresh. It lands the value `Current` unless a mark came after the node started it.
- A successful refresh does not mean `Current`. `handle.refresh` joins a refresh already running with the same params, which may have read the server before a mark: the call succeeds and the value stays `Stale`. A refresh the node had started when the mark came lands `Stale`, even one whose body had not run yet; one that starts after the mark, such as one still waiting behind a call, lands `Current`.
- A call's check of its own node's `validity.state` does not refuse a call made on stale data. The call waits behind a refresh already running, and by the time its body reads `context.validity.state` the value can be `Current`. `context.validity` holds only `state`.
- Only `handle.read`, a first watcher of `handle.state`, or `invalidate` on a watched node starts a stale refresh; that `invalidate` shares a refresh queued but not begun, and a watched value left stale with none in flight starts the next. A screen kept mounted while hidden does none of these, so run `handle.read` when it shows again.
- A refresh that fails on a stale value, or interrupts itself, holds: nothing starts another until the next `invalidate`, or, under `timeBound`, until `staleAfter` has passed since the failure. A render loop cannot hammer a failing fetch.
- An operation body says its node's validity with `Frond.Journal.invalidate` or `Frond.Journal.confirm`. Said in a stage, the word goes into the innermost one and lands with its writes, the last word winning; a section that fails, dies or is interrupted marks nothing. Said outside any stage, it applies at once and stays whatever the call does next, so a server write that may have gone through says `Effect.ensuring(Frond.Journal.invalidate)` around its request, outside the stage ([Server data](server-data.md)). A refresh that a landed `invalidate` starts on a watched node waits for the lane the call holds, so it runs once the body ends. It can run before the caller's own code hears the call's answer. A dependency view's `validity.invalidate` is not the call's word: it marks the dependency at once, as its handle's does, and stays if the call then fails.
- A server write made by another node's operation, such as a form's submit, marks the node that loads the data through `Effect.ensuring(context.dependencies.directory.validity.invalidate)`, `directory` being the declared name. The mark lands whether the request succeeds, fails, or is interrupted, since a request that did not answer may still have written.

## Answers

| Call | Answers |
| --- | --- |
| `resultValidity` | A node field: `{ policy: "static" }` (default, never stale), `{ policy: "manual" }` (stale when the app marks it), or `{ policy: "timeBound", staleAfter }` (stale when a read finds the positive finite duration `staleAfter` passed since the value landed; no timer runs). |
| `handle.validity` | `state`, a Sorus computed of `ValidityState`. On a node whose policy is not `static`, also `invalidate`: an Effect that marks the held value stale and answers once marked, without waiting for the refresh. |
| `handle.landedAt` | A Sorus computed: epoch milliseconds, from the runtime's clock, when the held value last landed. `undefined` while the node holds none. |
| `handle.revision` | A Sorus computed counting each landing `landedAt` stamps, and each journal stage an operation landed ([Operations](operations.md)). |
| `ValidityPolicy` | `"static"`, `"manual"`, or `"timeBound"`: the `policy` of `resultValidity`. |
| `ValidityState` | `{ _tag: "Current" }` or `{ _tag: "Stale", staleAt }`, `staleAt` in epoch milliseconds. A node holding no value, and a new incarnation, read `Current`. |
| `ValidityCause` | Why a `ValidityChanged` event fired: `"invalidate"` and `"staleAfter"` make the value stale, `"refresh"` and `"confirm"` make it current. |
| `Frond.Journal.invalidate`, `Frond.Journal.confirm` | An operation body's word, applied as its stage lands, or at once outside any stage: `invalidate` marks its node's value stale; `confirm` marks it current, unless something else marked it stale after the word, and restarts `staleAfter` from then. |

## See also

- [Params and refresh](https://frondruntime.dev/docs/nodes/refresh): the refresh a stale read starts
- [Operations](operations.md): bodies that say `Frond.Journal.confirm`
- [Observability](https://frondruntime.dev/docs/tools/observability): `ValidityChanged` events
