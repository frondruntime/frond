# Server data

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/server-data.md.

## Load server data

`Tasks` loads the list once in its `acquire`, keeps the rows in a box, and derives the open count from them with a `Computed`. Its validity is `manual`, so a change made anywhere can say the list is out of date, and its `refresh` loads it again into the same box. `TaskServer` is a reference the host provides around start ([Services and SDKs](https://frondruntime.dev/docs/nodes/services)).

```ts
import { Frond } from "@frondruntime/core";
import { Box, Computed } from "@frondruntime/sorus";
import { Effect } from "effect";

class Tasks extends Frond.Node(
  {
    name: "Tasks",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{
      $rows: Box<ReadonlyArray<Task>>;
      $open: Computed<number>;
    }>(),
    // Stale when the app marks it, so a change made anywhere can say the list is out of date.
    resultValidity: { policy: "manual" },
  },
  {
    // The acquire's timeout bounds the request: no `Frond.timeout` inside.
    acquire: Frond.Acquire(
      function* (context) {
        const rows = yield* (yield* TaskServer).list();
        const $rows = Box.make(context.realm, rows);
        // Derived from the rows, never a second copy kept in step.
        const $open = Computed.make(context.realm, (read) =>
          read($rows).reduce((count, task) => (task.done ? count : count + 1), 0)
        );
        return { $rows, $open };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const rows = yield* (yield* TaskServer).list();
        context.update((_read, write) => write(context.result.$rows, rows));
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      complete: Frond.Operation(
        function* (_context, id: string) {
          // A request that failed or never answered may still have written, so the list is
          // marked stale in every case. The word is said outside any stage, so it applies at
          // once and stays whatever the call does next.
          yield* (yield* TaskServer).complete(id).pipe(Effect.ensuring(Frond.Journal.invalidate));
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}
```

## Change server data

The write is an operation of the node that holds the data. `complete` pipes the request through `Effect.ensuring(Frond.Journal.invalidate)`, outside any stage, so the word applies at once and stays whether the request answers, fails, dies, times out, or loses its caller, because a request that did not answer may still have written. A watched `Tasks` starts its refresh once the body ends, since a refresh waits for the lane the call holds; an unwatched one starts it at its next read, which serves the held rows meanwhile. A refresh the node had queued before the mark lands its rows `Stale`, and the next read loads them again ([Validity](validity.md)).

When the change is a step of another node's work, such as a form node that submits, that node's operation reads `Tasks` as a dependency and pipes the request through `Effect.ensuring` of the dependency view's `validity.invalidate`, which marks `Tasks` the same way. A node made only to hold another node's writes adds nothing.

The caller gets a typed failure, `Unreachable` or `TimedOut`, and no answer to decode: a write with no reply needs no "unknown" result. A screen that must show the change before the server confirms it opens its stage optimistic ([Optimistic operations](optimistic.md)).

## Pitfalls

| Writing this | Does this | Write instead |
| --- | --- | --- |
| `Frond.Journal.invalidate` said inside the stage that wraps the request | Marks nothing when the section fails, times out, or is interrupted before it ends, such as by its last caller leaving: a word in a stage lands only with the stage | `Effect.ensuring(Frond.Journal.invalidate)` outside the stage |
| A second node made only to hold the write, marking `Tasks` through its dependency view | Splits one node's data and its writes across two classes for nothing: the own operation's word outside a stage stays after a failure | An operation of `Tasks` |
| `Frond.timeout` around the only request of an acquire, refresh, or operation | Bounds the same request twice and hides which bound fired | The body's own `timeout` option |
| A second box for the open count, written next to the rows | Drifts from the rows the first time one write is missed | A `Computed` over the rows |
| Rows held as a plain field of the result | Keeps the first rows: the result object stays for the incarnation, and a refresh changes it only through its boxes | A box, written with `context.update` |
| The write as a workflow | Runs one workflow at a time with no timeout of its own, so a request that hangs holds every later run | An operation, as above |

A result that is a Sorus model decodes the server's answer before `context.update` and restores it inside ([Params and refresh](https://frondruntime.dev/docs/nodes/refresh), [Sorus](https://sorus.frondruntime.dev/docs/)).

## See also

- [Validity](validity.md): what marks a value stale and what refreshes it
- [Choosing the body](choosing.md): which body does which work
- [Services and SDKs](https://frondruntime.dev/docs/nodes/services): providing the server client
