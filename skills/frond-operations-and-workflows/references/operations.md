# Operations

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/operations.md.

Sections: Example, Rules, Answers, See also.

## Example

`Room` and `Chat` come from [Start](https://frondruntime.dev/docs/start). `join` writes `$joined` and `$viewers` in one journal stage, and `send` appends a message to `$messages`. A second `join` while one runs shares its answer, and a second `send` queues behind the first.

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

A component handler or any code outside Effect runs a call with `Frond.runEffect`, which answers an `Outcome` and ends the call with `Aborted` when its signal aborts.

```ts
import { Frond } from "@frondruntime/core";
import { Chat } from "./start";

export function sendFromHost(runtime: Frond.Runtime, text: string, signal: AbortSignal) {
  const chat = runtime.handle(Chat, { roomId: "general" });
  return Frond.runEffect(chat.operations.send(text), { signal });
}
```

## Rules

- Write a result's boxes in a journal stage: `Frond.Journal.stage((stage) => section)` opens one and `Frond.Journal.update(stage, recipe)` writes into it. A write outside any stage does not compile, since only the section holds a `stage`. A stage lands, with the validity word said in it, as its section succeeds, and stays landed whatever the call does after; a section that fails, dies or is interrupted drops it. Put the server call and the writes that record its result in one section, and give each server call that changes the backend its own stage, so a later failure does not take back a fact that already happened.
- A stage whose section ended lands even if every caller has left, the call timed out or a newer call superseded it, as long as the body still runs on its incarnation. Write the record that an outcome is unknown in a stage opened from a finalizer around the whole body, such as `Effect.onExit`, and it lands too. Once the node's incarnation ends or the runtime stops, an open stage is dropped. Inside a section, `Effect.timeout`, `Effect.race` and a concurrent `Effect.all` may write into the stage; a fiber the section starts itself, with `Effect.fork` or its variants, is not supported there. Put cleanup around a stage, not inside it: a stage opened under one whose section has ended, or a write or a validity word into a stage whose section has ended, is a defect. A call's body is interrupted once its last caller leaves, such as by an aborted `signal`: a stage still open is dropped, and stages that already ended stay. A save that must finish takes no signal tied to a closing screen.
- Compute each write from the recipe's `read` because the recipe runs when called and again as the stage lands, over the confirmed values then and the stage's own earlier writes.
- A write through `Realm.update` outside a journal stage shows at once and stays after a failed call. Use it for progress a reader should see, and for UI state such as a draft, from a method of the node class.
- A body names its own class in `context.self<Room>()`, because the call answers the body's own instance whatever class it names, and another class of the same shape compiles.
- A node runs one call at a time across all its operations. Admission compares only calls of one operation name, so `send` never supersedes `join`.
- An operation that calls a dependency's operation gets the same `ReadError` a handle's caller gets: a declared failure as `Failed`, a defect as a `Defect` value in the error channel, which `Effect.catch` catches. A declared failure it leaves unhandled reaches its own caller as `Failed` whose `failure` is the dependency's `Failed`. A dependency's defect it leaves unhandled does not nest: the caller gets a single `Defect`, not `Failed` wrapping it.
- Admission happens when a call is made, before its body runs, so a `latest` call whose body then fails or refuses its input has already superseded the running call.
- Refuse a submit made against a value the node has moved past by comparing revisions: the draft keeps `peek(handle.revision)` as it opens, the submit takes it as input, and the body fails with a conflict when `context.revision` differs. `context.revision` is read as the body starts, after the call's turn came, so a refresh or a stage that landed while the call waited counts. A write through `Realm.update` does not move the revision, so a draft written that way never conflicts with itself.
- Plain-data input is taken as a frozen copy and matched by its contents. Any other input, such as a `Blob` or a function, reaches the body as given and matches only the same object.
- Give an operation an `input` schema when something other than typed code calls it, such as the devtools hub, or when the type alone does not say what a body may take, such as an amount above zero. The schema types the body's input and each call's, even when the body takes no input, so leave the parameter unannotated. A call whose input fails the schema's type side, its checks included, dies before admission: it takes no turn and runs no body. A call made after `stop` began answers `Stopped`, even with an input its schema refuses. The check reads the frozen copy, which leaves out a field whose value is `undefined`, so declare such a field optional (`Schema.optional`), not `Schema.UndefinedOr`. The devtools hub shows the schema as JSON Schema and decodes the JSON it is handed with it. Without a schema nothing checks the input.

## Answers

| Call | Answers |
| --- | --- |
| `operations` | A field of a node's behavior, `Frond.Node`'s second argument: a record of operations by name. |
| `Frond.Operation(body, options)` | Declares one operation. `body` is a generator taking an `OperationContext` and at most one input. `options` needs `admission` and `timeout` (`"unbounded"` for none); `input`, an Effect `Schema` whose type is the input, checks each call and decodes the hub's JSON; `defects: "opaque"` keeps a defect's text out of every outlet ([Observability](https://frondruntime.dev/docs/tools/observability)). |
| `OperationContext` | What a body is handed: `result`, `key`, `dependencies`, `params`, `realm`, `revision`, `publish` ([Live work](live.md)), `validity.state` ([Validity](validity.md)), and `self<Room>()`, the node's instance typed as its class, for its members. |
| `Frond.Journal.stage(section, options)` | Runs `section(stage)` with a new Sorus stage and answers what the section answers. The stage lands as the section succeeds and drops as it fails. `{ optimistic: true }` shows its writes while the section runs ([Optimistic operations](optimistic.md)); only a stage opened directly in the body takes it. A stage opened inside another lands into it. |
| `Frond.Journal.update(stage, recipe)` | Adds the writes of `recipe(read, write)` to `stage`, an Effect of nothing. |
| `Frond.Journal.invalidate`, `Frond.Journal.confirm` | The body's validity word, into the innermost stage, landing with it ([Validity](validity.md)). Outside any stage it applies at once. |
| `Admission` `"queue"` | A later call waits its turn. |
| `Admission` `"reject"` | A later call is refused while a call of its name runs or waits. It answers `Interrupted` with reason `Rejected`. |
| `Admission` `"join"` | A later call with the same input joins the call of its name, running or queued, and shares its answer. Another input queues. |
| `Admission` `"latest"` | A later call supersedes the calls of its name, aborting the running body's signal. They answer `Interrupted` with reason `Superseded`. The same input as the newest call joins it. |
| `handle.operations` | One function per operation, taking its input and answering an Effect of its output. A call on an `Idle` node acquires first; on a failed node it answers the failure. |
| `handle.revision` | A Sorus computed: how many times the node's value or part of it has landed, by the acquire that committed a value, each refresh that landed, and each journal stage that landed; 0 before any. It never goes back, an evict included, while the handle is held. A write through `Realm.update` does not move it. |
| `context.revision` | What `handle.revision` read as the body started. |
| `handle.busy` | A Sorus computed boolean, true through an acquire and from a call's or refresh's admission until it settles. |
| `Frond.runEffect(effect, { signal })` | Runs an Effect of a handle to a promise of its `Outcome`. The promise never rejects. |
| `OperationInput<Node, "name">`, `OperationOutput<Node, "name">` | The input and output types of a node class's operation. |
| `OperationsOf<Node>` | The type of a node class's `handle.operations`, one function per operation, for code that takes them apart from the handle. |

## See also

- [Choosing the body](choosing.md): an operation, a refresh, a live body, or a workflow
- [Optimistic operations](optimistic.md): showing a change before the server confirms it
- [Failures](https://frondruntime.dev/docs/failures/failures): what a failed call answers
- [Validity](validity.md): marking a value stale or current from a call
- [Params and refresh](https://frondruntime.dev/docs/nodes/refresh): a refresh runs in the same lane
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): the scope a call body runs in
- [Error catalogue](https://frondruntime.dev/docs/reference/errors#interruption-reasons): every interruption reason
