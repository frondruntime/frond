# @frondruntime/core

Frond's runtime: nodes that load, hold, and change an app's state, with their work written as
Effect and their state held in Sorus boxes. Every call is a member of `Frond`, and test runtimes
come from `@frondruntime/core/testing` as `Testing`.

1.0 is in beta under npm's `next` tag; a bare `@frondruntime/core` installs the 0.x line.

```bash
bun add @frondruntime/core@next @frondruntime/sorus@next @frondruntime/sorus-effect@next effect
```

`effect` 4.1 or a later 4.x, `@frondruntime/sorus`, and `@frondruntime/sorus-effect` are peer
dependencies, and the Sorus packages are pinned to the exact version this package lists.

## A node

A node is a class that extends `Frond.Node(declaration, behavior)`: the declaration names the node
and types its key and result, and the behavior holds its acquire and its operations, each an Effect
generator with its own timeout. `Room` loads a title, holds two Sorus boxes, and its `join`
operation writes both in one journal stage, which lands as its section ends.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";

export class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ title: string; $joined: Box<boolean>; $viewers: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          title: `Room ${context.key.roomId}`,
          $joined: Box.make(context.realm, false),
          $viewers: Box.make(context.realm, 0),
        });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      join: Frond.Operation(
        function* (context) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$joined, true);
              write(context.result.$viewers, read(context.result.$viewers) + 1);
            })
          );
        },
        // A second click while the first join runs shares its answer.
        { admission: "join", timeout: "5 seconds" }
      ),
    },
  }
) {}

export const joinGeneral = (realm: Frond.RuntimeOptions["realm"]) =>
  Effect.gen(function* () {
    const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
    const room = runtime.handle(Room, { roomId: "general" });
    return yield* Effect.gen(function* () {
      yield* room.operations.join();
      const { result } = yield* room.read;
      return result.title;
    }).pipe(Effect.ensuring(runtime.stop));
  });
```

- Documentation: <https://frondruntime.dev/docs/start>
- Rules for a coding agent ship in this package, at `node_modules/@frondruntime/core/AGENTS.md`.
- React hooks: `@frondruntime/react`. Devtools: `@frondruntime/devtools` and `@frondruntime/hub`.

MIT licensed.
