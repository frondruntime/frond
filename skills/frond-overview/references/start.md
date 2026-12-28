# Start

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/start/index.md.

Sections: Example, Rules, Answers, See also.

## Example

The chat app has two nodes. `Room` loads a title and holds two Sorus boxes, `$joined` and `$viewers`;
its `join` operation writes both. `Chat` holds the room's messages; its `send` operation appends
one.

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
```

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";

export class Chat extends Frond.Node(
  {
    name: "Chat",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ $messages: Box<readonly string[]> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $messages: Box.make(context.realm, [] as ReadonlyArray<string>),
        });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      send: Frond.Operation(
        function* (context, text: string) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$messages, [...read(context.result.$messages), text]);
            })
          );
          return text;
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

The host starts the runtime once with its realm, takes a handle for each node, reads `Room`, calls
`join` and `send`, and stops the runtime.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

export function runChat(realm: Frond.RuntimeOptions["realm"]) {
  return Effect.gen(function* () {
    const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
    const key = { roomId: "general" };

    return yield* Effect.gen(function* () {
      const { result: room } = yield* runtime.handle(Room, key).read;
      yield* runtime.handle(Room, key).operations.join();
      const sent = yield* runtime.handle(Chat, key).operations.send("hello");
      return { title: room.title, sent };
    }).pipe(Effect.ensuring(runtime.stop));
  });
}
```

## Rules

- Install `@frondruntime/core@next` with its peer dependencies `@frondruntime/sorus@next`,
  `@frondruntime/sorus-effect@next`, and `effect`; React adds `@frondruntime/react@next`,
  `@frondruntime/sorus-react@next`, and `react`. The 1.0 beta of Frond and of Sorus is under npm's
  `next` tag, and a bare name installs an older line.
- The Sorus packages are pinned to the exact version core lists, so one copy of Sorus serves Frond and the app.
- Start one runtime per host with the host's Sorus realm. Every box a node makes belongs to that
  realm, so a box read elsewhere throws.
- Make a result's boxes with `context.realm`, and write them in an operation through a journal stage,
  `Frond.Journal.stage` and `Frond.Journal.update`. [Operations](https://frondruntime.dev/docs/work/operations) says when the writes land.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Runtime.start({ realm, closeTimeout })` | Starts the runtime ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)). |
| `runtime.stop` | Ends every node ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)). |
| `runtime.handle(Room, key)` | A handle to one instance ([Nodes and handles](https://frondruntime.dev/docs/nodes/nodes)). |
| `handle.read` | The instance, whose `result` holds the boxes ([Nodes and handles](https://frondruntime.dev/docs/nodes/nodes)). |
| `handle.operations.send(text)` | Runs an operation in the node's lane ([Operations](https://frondruntime.dev/docs/work/operations)). |
| `useNode(Room, key)` | The node's value in a component, suspending while it loads ([React](https://frondruntime.dev/docs/react/react)). |
| `Testing.start()` | A runtime for one test ([Testing](https://frondruntime.dev/docs/tools/testing)). |

## See also

- [Why Frond](why.md): why work has a scope and writes land together
- [Developing with an agent](agent.md): let a coding agent see and drive the running app
- [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes): keys and states
- [Failures](https://frondruntime.dev/docs/failures/failures): a failed read
