# Choosing the body

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/choosing.md.

## Example

`Nickname` is the name a person shows in rooms. Saving a new one is one server call whose answer
is the node's new state: the node's `rename` operation writes it back. The draft being typed is UI state, written at once by
`setDraft` ([Operations](operations.md)).

```ts
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Context, type Effect } from "effect";

/** The server refused the name: another person shows it. */
class NicknameTaken extends Frond.Failure.Tagged("NicknameTaken")<{ readonly name: string }>({
  recovery: "none",
  report: "expected",
}) {}

// How the app reaches the account server. The host and each test provide it.
interface Accounts {
  readonly nickname: () => Effect.Effect<string>;
  readonly rename: (name: string) => Effect.Effect<string, NicknameTaken>;
}

const Accounts = Context.Reference<Accounts>("app/Accounts", {
  defaultValue: () => {
    throw new Error("app/Accounts is not provided: provide it around Frond.Runtime.start");
  },
});

class Nickname extends Frond.Node(
  {
    name: "Nickname",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $name: Box<string>; $draft: Box<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const name = yield* (yield* Accounts).nickname();
        return { $name: Box.make(context.realm, name), $draft: Box.make(context.realm, name) };
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      // One server call that changes one node: an operation, not a workflow.
      rename: Frond.Operation(
        function* (context, name: string) {
          const saved = yield* (yield* Accounts).rename(name);
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) => write(context.result.$name, saved))
          );
          return saved;
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {
  /** What the person is typing: UI state, shown at once, outside any operation. */
  setDraft(text: string): void {
    Realm.update(this.realm, (_read, write) => write(this.result.$draft, text));
  }
}
```

## Rules

- Write every change to one node's state as its operation, because only an operation's journal stages land their writes together, land none when their section fails, and run under the operation's admission and timeout.
- Write a server change as an operation of the node that loads the data, its request piped through `Effect.ensuring(Frond.Journal.invalidate)` outside any stage ([Server data](server-data.md)), because a failed call may still have written and a word in a stage lands only with the stage. Give that node a `manual` or `timeBound` validity and a `refresh`: the default `static` value never goes stale, so the word has nothing to mark.
- Use a workflow ([Workflows](workflows.md)) only for ordered steps over several nodes whose landed steps `recover` must put right, because a runtime runs one workflow at a time, so a workflow per change holds the rest.
- Load a held value again with a `refresh` ([Params and refresh](https://frondruntime.dev/docs/nodes/refresh)) and its validity ([Validity](validity.md)), never an operation that loads again, because only a refresh lands new params and a stale read starts only a refresh.
- Keep a poll, a socket, or a feed in the live body ([Live work and channels](live.md)), never in an operation that loops, because a node runs one call at a time and the loop holds every other call.

## Writes

Five places write a node's boxes. A direct `Realm.update` is the author's own Sorus write, and
Frond's ordering and rollback do not apply to it; the table says what each place does, and the
author picks the one the logic needs.

| Write | Runs in the lane | Shows | After a failure |
| --- | --- | --- | --- |
| `Frond.Journal.update` in an operation | yes, under its admission and timeout | as its section succeeds, with the others in the stage | dropped; a stage that already landed stays |
| the same, in a stage opened `{ optimistic: true }` | yes | from its first write | taken back as the section fails |
| `context.update` in a refresh | yes, as `latest` | as the refresh lands, with its params | dropped with the params |
| `context.update` in a live body | no | at once | stays |
| `Realm.update`, from a class method or a handler | no | at once | stays, and marks no validity |

## See also

- [Workflows](workflows.md): steps over several nodes, and `recover`
- [Live work and channels](live.md): work that runs while a node is ready
