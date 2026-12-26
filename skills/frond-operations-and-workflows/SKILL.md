---
name: frond-operations-and-workflows
description: "Use for any change to Frond state (a save, submit, or server call: an operation, never a workflow) or work that keeps going: admission, Frond.Journal stages, optimistic writes, live bodies, channels, validity, refresh on stale, workflows over several nodes. For the node itself use frond-nodes."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond operations, live work, validity, and workflows

Changes and keeps a node's state: operations and what a second call does, live work and channels, validity, and workflows that put right the steps that landed.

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

3. **An operation writes in `Frond.Journal.stage((stage) => section)`,
   through `Frond.Journal.update(stage, recipe)`.** The stage lands as its
   section succeeds and stays; a section that fails or is interrupted
   lands none of it. One stage per server change. A refresh writes with
   `context.update`. Keep a recipe a function of its `read`: it runs again.

## Rules

7. **A node runs one call at a time; `admission` decides what a second
   call of the same operation does.** `"queue"` waits its turn,
   `"reject"` is refused, `"join"` shares the call with the same input,
   and `"latest"` supersedes the calls before it, unless its input equals
   the newest call's, which it joins.
   - Admission happens when the call is made, before its body: a `latest`
     call whose body then fails has already superseded the others.
   - Admission compares only calls of one operation name, so `send` never
     supersedes `join`.
   - A call's body is interrupted once its last caller leaves, such as by
     an aborted `signal`: an open stage drops with all inside it; ended outer
     stages stay. A save that must finish takes no closing screen's signal.
   - `{ optimistic: true }` on a stage shows its writes while it runs.
   - A write through `Realm.update` outside a journal stage shows at once
     and stays after a failed call. Use it for progress a reader should
     see, and for UI state such as a draft, from a method of the node
     class. A body reaches the instance as `context.self<Room>()`.
   - Never give a node class a member that answers an Effect or a promise:
     a consumer would run it outside the lane, with no timeout or scope.
   - Plain-data input is taken as a frozen copy and matched by its
     contents. Any other input, such as a `Blob` or a function, matches
     only the same object.

8. **A live body runs while the node is ready.**
   - It starts once per incarnation after the acquire lands `Ready`, and
     never delays it. A refresh that lands other params restarts it.
   - It yields only Effects that cannot fail, so it handles each failure
     itself. A defect is reported and ends the run until a refresh lands
     other params, or the next incarnation.
   - Its `context.update` writes at once, as `Realm.update` does: a live
     body has no call to land with.
   - It runs until the incarnation ends; a poll that should pause while
     unwatched wraps itself in Sorus's `Program.whileObserved`.
   - A channel is the object `Frond.Channel.define` answers; two channels
     with one name are distinct, so share the object. `context.subscribe`
     receives from the call; `runtime.subscribe` only from when its stream
     runs. An earlier publish is lost.

9. **A node whose validity policy is `manual` or `timeBound` declares a
   `refresh`.** Nothing else loads a stale value again (`confirm` only marks
   it current), and a declaration without one does not compile.
   - A read of a stale value answers the held result at once and starts
     one refresh, which later reads share.
   - A successful refresh does not mean `Current`: a joined refresh that
     had started before a mark lands the value `Stale`. A call made while
     `Stale` can wait behind that refresh and run, so a check of its own
     node's `validity.state` is no guard against acting on older data.
   - A refresh that fails on a stale value holds until the next
     `invalidate`, or under `timeBound` until `staleAfter` has passed, so
     a render loop cannot hammer a failing request.

10. **A runtime runs one workflow at a time, and nothing undoes a step.**
    - It holds back only other workflows: node calls, reads, and refreshes
      run while it does.
    - `program(runtime, input)` and `recover(cause, runtime, input)` take
      the run's input, and `runtime.workflow(definition, input)` passes it.
      A run of the same definition and an equal input joins one in flight
      or queued; any other queues. Define a workflow once at module level:
      each `Frond.Workflow.define` makes a new definition.
    - A program fails only with a `ReadError`. Make each step a call on a
      handle, which its body's timeout bounds. Fail with the program's own
      failure, `TimedOut` from `Frond.timeout` included, as
      `Effect.fail<Frond.ReadError<E>>({ _tag: "Failed", failure })`.
    - The runtime owns the run: a caller that stops waiting leaves it
      running.
    - `recover` runs after the program fails or dies, before the next run,
      and puts right the steps that landed. Callers get the program's
      failure.

### Which body does the work

Pick the body by what the work is before writing it. A change written as a
workflow holds every other workflow of the runtime, has no timeout of its
own, and lands its writes one by one with nothing to take them back.

| The work | Write it as | Never as |
| --- | --- | --- |
| Load a node's value | its `acquire` | an operation called after the first read |
| Change server data a node loads | an entry of that node's `operations`, its request piped through `Effect.ensuring(Frond.Journal.invalidate)` outside any stage; from another node's operation, such as a form's submit, `Effect.ensuring` of the dependency view's `validity.invalidate` | `Frond.Journal.invalidate` inside the request's stage, which marks nothing when the section fails; a node made only to hold the write; or a workflow |
| Change one node's state, writing back the answer of its call | an entry of its `operations`, writing in a `Frond.Journal.stage` | a workflow, or a `Realm.update` after an Effect |
| Load the held value again, or with other params | its `refresh`, run by `handle.refresh` or a stale read | an operation that loads again |
| Say the held value is out of date | `resultValidity`, then `invalidate` on `handle.validity`, or `Frond.Journal.invalidate` in an operation | an evict |
| Poll, stream, or take host input while ready | its `live` body, and a channel for host input | an operation that loops |
| Show a change before the server confirms it | `{ optimistic: true }` on the operation's `Frond.Journal.stage`, the guess written before the request | a `Realm.update` guess undone by hand |
| Keep UI state no server sees, such as a draft | `Realm.update` in a method of the node class | an operation |
| Ordered steps over several nodes, putting right the ones that landed | `Frond.Workflow.define`, each step a call on a handle | one node's operation reaching into others |

- An operation that needs another node's value reads it through a
  dependency; it stays an operation.
- A dependency's operation fails with a `ReadError`, its defect included as
  a `Defect` value, so a `catch` around it catches defects too.
- A workflow's steps are `handle.operations` calls, evicts, and retries,
  so each change lands in its node's lane under that node's timeout.

## Examples

### Choosing the body

`Nickname` is the name a person shows in rooms. Saving a new one is one server call whose answer
is the node's new state: the node's `rename` operation writes it back. The draft being typed is UI state, written at once by
`setDraft` ([Operations](references/operations.md)).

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

### Optimistic operations

`Likes` holds a message's like count. Its `like` operation opens a visible Sorus stage
([Stages](https://sorus.frondruntime.dev/docs/state/stages)) with `{ optimistic: true }`: every
reader sees the guess at once, and the server's count replaces it as the stage lands.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

/** The server refused the like, such as for a deleted message. */
class LikeRefused extends Frond.Failure.Tagged("LikeRefused")({
  recovery: "none",
  report: "expected",
}) {}

// How the app sends a like. The host and each test provide it; it answers the server's count.
const SendLike = Context.Reference<(messageId: string) => Effect.Effect<number, LikeRefused>>(
  "app/SendLike",
  {
    defaultValue: () => {
      throw new Error("app/SendLike is not provided: provide it around Frond.Runtime.start");
    },
  }
);

class Likes extends Frond.Node(
  {
    name: "Likes",
    key: Frond.Key.structure<{ readonly messageId: string }>(),
    result: Frond.Result.type<{ $count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      like: Frond.Operation(
        function* (context) {
          return yield* Frond.Journal.stage(
            (stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) =>
                  write(context.result.$count, read(context.result.$count) + 1)
                );
                const count = yield* (yield* SendLike)(context.key.messageId);
                yield* Frond.Journal.update(stage, (_read, write) =>
                  write(context.result.$count, count)
                );
              }),
            { optimistic: true }
          );
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

### Validity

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

### Workflows

`SignOut` is the chat app's sign-out: it clears the kept name, then evicts `Session` ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)), which closes `Transport` and every node that read either. `recover` evicts the session when the program failed before its evict landed.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Names, Session } from "./session";

const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: (runtime) =>
    Effect.gen(function* () {
      (yield* Names).clear();
      yield* runtime.handle(Session).evict;
    }),
  // The name is gone either way; end the session even when the evict did not land.
  recover: (_cause, runtime) => runtime.handle(Session).evict,
});
```

`SignIn` takes the name as its input, keeps it, and retries `Session`. A host outside Effect runs it with `Frond.runEffect` ([Operations](references/operations.md)).

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Names, Session } from "./session";

// The name is the run's input: two sign-ins with the same name share one run.
const SignIn = Frond.Workflow.define({
  name: "SignIn",
  program: (runtime, name: string) =>
    Effect.gen(function* () {
      (yield* Names).save(name.trim());
      yield* runtime.handle(Session).retry;
    }),
  // A refused sign-in stays on the session as its failure, so nothing is put right.
  recover: () => Effect.void,
});

const signIn = (runtime: Frond.Runtime, name: string) =>
  Frond.runEffect(runtime.workflow(SignIn, name));
```

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [choosing.md](references/choosing.md) | Read before writing code that loads, changes, or keeps up a node's state, to pick between an operation, a refresh, a live body, and a workflow. |
| [operations.md](references/operations.md) | Read when a node needs a change that does I/O, to write boxes so they land together and to choose what a second call does. |
| [optimistic.md](references/optimistic.md) | Read when a change should show before the server confirms it, such as a like or a sent message, and go back if the server refuses. |
| [live.md](references/live.md) | Read when a node keeps a poll, a socket, or a feed running while it is ready, or takes input the host publishes. |
| [validity.md](references/validity.md) | Read when a node's value can go stale and a screen should keep showing it while a refresh fetches again. |
| [server-data.md](references/server-data.md) | Read when a node loads data from a server, or when a screen changes data the server holds and other nodes show. |
| [workflows.md](references/workflows.md) | Read when work spans several nodes in steps, such as sign-out, or when a step that failed must be put right. |
| [recipes.md](references/recipes.md) | Read when paging a list, failing on an answer outside the protocol, confirming across two nodes, clearing a node when its screen is left, holding a state machine in a node, or checking a habit against what Frond does instead. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, reports and events, or attaching devtools.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
