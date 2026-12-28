# Params and refresh

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/nodes/refresh.md.

Sections: Example, Building on what landed, A model result, Rules, Answers, See also.

## Example

`Directory` is a room directory filtered by a `filter` param. `params` supplies the first params. `refresh` fetches again with params a caller hands it and writes the rooms into the box the acquire made, so the instance and its result stay the same.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";

class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<string>> }>(),
    params: Frond.Params(() => ({ filter: "all" })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const rooms = yield* search(context.params.filter);
        return { $rooms: Box.make(context.realm, rooms) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const rooms = yield* search(context.params.filter);
        // Lands with the new params, into the box the acquire made.
        context.update((_read, write) => write(context.result.$rooms, rooms));
      },
      { timeout: "5 seconds" }
    ),
  }
) {}
```

The test refreshes with another filter, then with an empty one that fails.

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm, Source } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Directory } from "./refresh";

test("a refresh writes the rooms and lands its params, and a failed one changes neither", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const directory = runtime.handle(Directory);
        const paramsOf = () => Realm.untracked(runtime.realm, (read) => read(directory.params));
        const original = yield* directory.read;
        expect(Source.peek(original.result.$rooms)).toEqual(["lobby", "garden", "library"]);

        yield* directory.refresh({ filter: "li" });
        expect(Source.peek(original.result.$rooms)).toEqual(["library"]);
        expect(paramsOf()).toEqual({ filter: "li" });
        expect(yield* directory.read).toBe(original);

        expect(yield* Effect.flip(directory.refresh({ filter: "" }))).toEqual({
          _tag: "Failed",
          failure: "filter must not be empty",
        });
        expect(Source.peek(original.result.$rooms)).toEqual(["library"]);
        expect(paramsOf()).toEqual({ filter: "li" });
      } finally {
        yield* runtime.stop;
      }
    })
  ));
```

A screen reads `Directory` with `Frond.Params.keep`, starts its field from `handle.params`, refreshes on each change, and shows a failed refresh from `handle.refreshState`.

```tsx
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Directory } from "./refresh";

// The filter lives in the node's params, so every screen that reads `Directory` shares one. The
// field starts from the landed params; each change aims a refresh at new ones, and the latest wins.
export function DirectoryScreen() {
  const directory = useNode(Directory, Frond.Key.none, Frond.Params.keep);
  const handle = useHandle(Directory);
  const rooms = useValue(directory.result.$rooms);
  const params = useValue(handle.params);
  const refreshing = useValue(handle.refreshState);
  return (
    <section>
      <input
        aria-label="Filter rooms"
        defaultValue={params.filter}
        onChange={(event) => void Frond.runEffect(handle.refresh({ filter: event.target.value }))}
      />
      {refreshing._tag === "Failed" ? <p>Could not filter the rooms</p> : null}
      <ul>
        {rooms.map((room) => (
          <li key={room}>{room}</li>
        ))}
      </ul>
    </section>
  );
}
```

## Building on what landed

A refresh handed a function computes its params from the ones that land before its turn. For a `Feed` node whose params hold a `page`, a "more" button that loads the next page hands one, so two quick presses ask for pages 2 and 3, never page 2 twice:

```ts
const nextPage = (runtime: Frond.Runtime) =>
  runtime.handle(Feed).refresh((landed) => ({ ...landed, page: landed.page + 1 }));
```

With no refresh in flight the function is called at once on `handle.params`. Otherwise it waits behind every refresh in flight and is called as its turn comes. A refresh handed whole params, such as a new filter, supersedes it. A dependent hands one the same way: `context.dependencies.feed.refresh((landed) => ...)`.

`handle.aimedParams` reads the params the newest refresh in flight aims at, or else `handle.params`. A screen that shows the filter being fetched, not the one on screen, reads it.

## A model result

A refresh of a `Model.Schema` result from `@frondruntime/sorus-effect` decodes the answer outside `context.update` and restores it inside the recipe. The result stays the instance the acquire made, and the restore lands or is dropped with the refresh's other writes.

`FloorPlan` holds one floor of rooms as a model. Its acquire decodes the first answer, and its refresh decodes the next one and restores it into the floor the acquire made.

```ts
import { Frond } from "@frondruntime/core";
import { Model } from "@frondruntime/sorus-effect";
import { Effect, Schema } from "effect";

class Room extends Model.Schema<Room>("Room")({
  id: Schema.String,
  $title: Model.boxField(Schema.String),
}) {}

class Floor extends Model.Schema<Floor>("Floor")({
  id: Schema.String,
  $rooms: Model.collectionField(Room, { keyOf: (room) => room.id }),
}) {}

// Stands for the request: the answer is wire data, not yet a `Floor`.
const fetchFloor = (filter: string) =>
  Effect.succeed({
    id: "ground",
    rooms: [{ id: "lobby", title: filter === "all" ? "Lobby" : "Main lobby" }],
  });

class FloorPlan extends Frond.Node(
  {
    name: "FloorPlan",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<Floor>(),
    params: Frond.Params(() => ({ filter: "all" })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const answer = yield* fetchFloor(context.params.filter);
        return Model.decode(context.realm, Floor)(answer);
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const answer = yield* fetchFloor(context.params.filter);
        const next = Model.decode(context.realm, Floor)(answer);
        context.update((_read, write) => {
          write.restore(context.result, next);
        });
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

export const refreshFloor = (runtime: Frond.Runtime, filter: string) =>
  runtime.handle(FloorPlan).refresh({ filter });
```

A schema whose decoding needs services takes a third argument to `Model.decode`, a `Context.Context` holding them; `Floor` needs none, so it takes two.

Do not call `Model.decode` or `Model.restore` inside the recipe: a decode makes instances, and a recipe runs again when the refresh lands. A refresh whose recipe calls `Model.restore` ends in `Defect`. For `Floor` and an answer that fits it, the defect's code is `sorus/made-in-recipe`, because the decode makes a collection, and a box for each room. An answer that does not fit the schema also ends the refresh in `Defect`, but the schema failure has no code.

An operation that answers with the server's copy, such as a save, restores it in one line after the request, outside any stage: `Model.restore(context.realm, Floor)(context.result, answer)` decodes `answer` and restores it into the held floor in an update of its own. It lands at once and stays when the body fails after it, which fits the server's own answer. A refresh does not use it: its writes go through `context.update`, so a refresh that fails, is interrupted, or is superseded drops them with its params.

`write.restore` requires the held model's own plain fields, those without `$` such as `Floor`'s `id`, to equal the decoded instance's. A difference throws `sorus/restore-plain-field`, and the refresh ends in `Defect`. A collection row is not held to this: when a row under a held key has other plain fields, the decoded row replaces it. The held model's own `Model.context` fields are not compared, and it keeps its services; a context field inside a plain value is compared by default.

## Rules

- Params are a plain object of plain data, and a refresh aims at the whole object, never a patch, so a field it omits is not carried over. Params compare by value, as a key does.
- A value two consumers need to differ on at the same time belongs in the key, not the params: each instance has one set of params.
- A refresh changes the value only through boxes in the result, written with `context.update`, because the result object stays for the incarnation. The writes land with the params; a refresh that fails, is interrupted, or is superseded drops both.
- A refresh runs in the node's lane as `latest`. One aimed at the params in flight joins it; one aimed elsewhere supersedes it and interrupts its body.
- A refresh handed a function queues behind every refresh in flight instead. A refresh handed none joins the refresh in flight: the running one when one runs, else the newest queued, a refresh handed a function included. The function is called once its turn comes, on the params that landed by then, or on the ones before them when the refresh ahead failed. A function that throws or answers no plain data ends that refresh in `Defect` and leaves the params as they were.
- A refresh body names its own `timeout`; the acquire's does not carry over. With no incarnation, a refresh aimed at the params the next acquire fetches with, or at others with no earlier read, call or refresh waiting, runs or shares the acquire under the acquire's timeout; on a failed node, only other params restart it.

## Answers

| Call | Answers |
| --- | --- |
| `params: Frond.Params((key) => P)` | The node's first params, read once per instance from its key, so params a refresh landed end with the instance. A node that declares `params` declares a `refresh`. |
| `refresh: Frond.Refresh(body, options)` | Declares how the node fetches again. The body reads `context.params`, the params it aims at. |
| `RefreshContext` | The body reads its aimed params as `context.params` and the landed params through the computed at `context.self<T>().params`. Its read-only `context.validity.state` is a Sorus computed of `Current` or `Stale` and reflects invalidations during the body. Under `resultValidity: { policy: "timeBound", staleAfter }`, it becomes `Stale`, from expiry, only after a read notices that `staleAfter` has passed; until then the refresh body reads `Current` ([Validity](https://frondruntime.dev/docs/work/validity)). `update(recipe)` stages writes to the result's boxes. The recipe runs again at landing, so it computes from its `read` argument. Use `context` and its `validity` view only while the refresh body runs; a `context` kept afterward keeps the node's instance from being collected. |
| `RefreshOptions` | `timeout`, required, bounds the body once the lane runs it. `defects: "opaque"`, optional, keeps a defect's text out of every outlet ([Observability](https://frondruntime.dev/docs/tools/observability)). |
| `handle.refresh(params?)` | An Effect that answers `void` once the refresh has landed, or a `ReadError` if it ended without landing. Success does not mean the value is `Current` ([Validity](https://frondruntime.dev/docs/work/validity)). With no params it aims at the params in flight, else the landed ones. Handed `(landed) => params`, it aims at what the function answers once its turn comes. |
| `RefreshCall` | The type of `handle.refresh`: no argument for a node without params, else whole params or a function of the landed params. Params that are not plain data, or params for a node that declares none, die with a `TypeError`. |
| `handle.params` | A Sorus computed of the landed params, or of the params the next acquire aims at. `undefined` for a node without params. |
| `handle.aimedParams` | A Sorus computed of the params the newest refresh in flight aims at, or else of `handle.params`. A refresh handed a function counts once its turn has computed its params. |
| `handle.refreshState` | A Sorus computed of a `RefreshState`: `Settled`, `Running`, `Failed`, or `Defect`. A failure stays until a refresh lands or the incarnation ends. |
| `RefreshState` | The union `handle.refreshState` holds. |
| `Frond.Params.keep` | Passed in a hook's params position, reads the node with the params it holds and sets none. See [React](https://frondruntime.dev/docs/react/react). |

## See also

- [Nodes and handles](nodes.md): the key, and evict and the next read
- [Validity](https://frondruntime.dev/docs/work/validity): a stale value starts a refresh
- [Live work and channels](https://frondruntime.dev/docs/work/live): landed params restart the live body
- [React](https://frondruntime.dev/docs/react/react): params and `Frond.Params.keep` in hooks
