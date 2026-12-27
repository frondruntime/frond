---
name: frond-overview
description: "Use first for any work with Frond (@frondruntime/core): where each call lives, the rules every body follows (one runtime per realm, a timeout on every body, journal-staged writes), and which skill covers each task. Then the task's skill, such as frond-nodes, or frond-hub for the running app."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond overview: where each call lives

Maps the whole runtime: each module and what it hands out, the three rules every body follows, and the call and the skill for each kind of task.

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

## Rules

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

### Where each call lives

Every call is a member of `Frond`, a field of a handle, a runtime, or the
`context` a body is handed, a hook, a testing helper, or an export of the
devtools or the hub; there is no other entry. Pages are under
<https://frondruntime.dev/docs/>.

| Module | Members | Page |
| --- | --- | --- |
| `Frond.Node` | the base of a node class, `Frond.Node(declaration, behavior)`: `name`, `key`, `result`, `dependencies`, `params`, `resultValidity`, then `acquire`, `operations`, `refresh`, `live` | `nodes/nodes` |
| `Frond.Result`, `Frond.Acquire`, `Frond.Operation`, `Frond.Refresh`, `Frond.Live` | `Frond.Result.type`, and each body's declaration, its body first and its options after | `nodes/nodes` |
| `Frond.Key` | `Frond.Key.singleton`, `Frond.Key.structure`, `Frond.Key.none` | `nodes/nodes` |
| `Frond.Dependency`, `Frond.Dependencies` | `Frond.Dependency.on`, `Frond.Dependencies` | `nodes/dependencies` |
| `Frond.Params` | `Frond.Params`, `Frond.Params.keep` | `nodes/refresh` |
| `Frond.Runtime` | `Frond.Runtime.start`, `Frond.Runtime.replace` | `failures/lifetime` |
| `Frond.Channel` | `Frond.Channel.define` | `work/live` |
| `Frond.Workflow` | `Frond.Workflow.define` | `work/workflows` |
| `Frond.Outcome` | `Frond.Outcome.getOrThrow`, `Frond.Outcome.all` | `failures/failures` |
| `Frond.Report` | `Frond.Report.from`, `Frond.Report.toError`, `Frond.Report.tags` | `tools/observability` |
| `Frond.Sensitive` | `Frond.Sensitive.seal`, `Frond.Sensitive.unseal`, `Frond.Sensitive.wipe`, `Frond.Sensitive.isSealed` | `tools/observability` |
| Functions | `Frond.runEffect`, `Frond.fromPromise`, `Frond.timeout`, `Frond.metaOf` | `work/operations`, `nodes/nodes`, `failures/failures` |
| Failures | `Frond.TimedOut`, `Frond.PromiseError`, `Frond.DependencyFailed`, `Frond.DependencyCycle` | `reference/errors` |
| `Frond.Failure` | `Frond.Failure.Tagged`, `Frond.Failure.SchemaTagged`, `Frond.Failure.classify`, `Frond.Failure.classification` | `failures/failures` |

| Handed out | Calls | Page |
| --- | --- | --- |
| `runtime`, by `Frond.Runtime.start` | `runtime.handle`, `runtime.stop`, `runtime.workflow`, `runtime.publish`, `runtime.subscribe`, `runtime.events`, `runtime.inspect`, `runtime.id` | `failures/lifetime`, `tools/observability` |
| `handle`, by `runtime.handle(Node, key?)` | `handle.state`, `handle.read`, `handle.evict`, `handle.retry`, `handle.operations`, `handle.busy`, `handle.landedAt`, `handle.revision`, `handle.validity`, and with a refresh `handle.refresh`, `handle.params`, `handle.aimedParams`, `handle.refreshState` | `nodes/nodes`, `nodes/refresh` |
| `Frond.Journal`, in an operation body | `Frond.Journal.stage`, `Frond.Journal.update`, `Frond.Journal.invalidate`, `Frond.Journal.confirm` | `work/operations`, `work/optimistic`, `work/validity` |
| `context`, by every body | `context.key`, `context.dependencies`, `context.params`, `context.realm`, `context.result`, `context.update` (refresh and live), `context.publish`, `context.subscribe`, `context.validity`, `context.self` | `work/operations`, `work/live` |
| `@frondruntime/react` | `FrondProvider`, `useRuntime`, `useNode`, `useNodes`, `useNodeRead`, `useHandle`, `Preload`, `handleOf`, `failureOf`, `usePublish` | `react/react` |
| `@frondruntime/core/testing` | `Testing.start`, `Testing.replace`, `Testing.ready`, `Testing.settle` | `tools/testing` |
| `@frondruntime/devtools`, `@frondruntime/hub` | the attach and tap functions, `encode`, `Protocol`; the hub's `start`, `follow`, and its tools | `tools/devtools` |

| Task | Call | Skill |
| --- | --- | --- |
| Start a runtime and find the call for a task | `Frond.Runtime.start`, this table | `frond-overview` |
| Declare a node class, its key, and its acquire | `Frond.Node`, `Frond.Key.structure` | `frond-nodes` |
| Read another node inside a body | `dependencies`, `Frond.Dependency.on` | `frond-nodes` |
| Load a node again with other params | `params`, `refresh`, `handle.refresh` | `frond-nodes` |
| Change a node's state | `operations`, `Frond.Journal.stage` | `frond-operations-and-workflows` |
| Poll, stream, or publish while a node is ready | `live`, `Frond.Channel.define` | `frond-operations-and-workflows` |
| Mark a value stale and refresh it | `resultValidity`, `Frond.Journal.invalidate`, `handle.validity` | `frond-operations-and-workflows` |
| Load server data, then change it from another node | `acquire`, `refresh`, `Effect.ensuring` of a dependency view's `validity.invalidate` | `frond-operations-and-workflows` |
| Run steps across nodes, and put right the ones that landed | `Frond.Workflow.define`, `recover` | `frond-operations-and-workflows` |
| Handle a failure, retry a node, or bound a step | `Frond.Outcome`, `handle.retry`, `Frond.Failure`, `Frond.timeout` | `frond-failures-and-cleanup` |
| Provide configuration, a client, or a third-party SDK | `Context.Reference`, a node's acquire with `Effect.acquireRelease`, `Frond.fromPromise` | `frond-nodes` |
| Close what an acquire opened, or stop the runtime | the acquire's scope, `runtime.stop` | `frond-failures-and-cleanup` |
| Show a node in React | `useNode`, `useNodes`, `useNodeRead`, `handleOf`, `failureOf` | `frond-react` |
| Test code on Frond with fakes | `Testing.start`, `Testing.ready`, `Testing.replace` | `frond-testing-and-tools` |
| Report failures or read events in code | `Frond.Report`, `runtime.events` | `frond-testing-and-tools` |
| See and drive the running app while building it, or in an end-to-end run | the devtools attach, the hub's tools | `frond-hub` |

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

### Write this instead

Habits from other state libraries, and what Frond does in their place.

| Writing this | Write instead |
| --- | --- |
| A fetch in a component effect, its answer kept in component state | A node whose `acquire` loads it, read with `useNode` |
| An `isLoading` flag and an `error` field beside the data | The node's `Frond.State`, through `useNodeRead`, or `useNode` under Suspense and an error boundary |
| A cache key invalidated after a mutation | `Effect.ensuring(Frond.Journal.invalidate)` around the request, outside any stage, in the loading node's operation |
| A `refetch()` call after a write | The next read, which refreshes a stale node |
| A second store kept in step with the first | A `Computed` over the first |
| A client or SDK built at module level | A `Context.Reference`, or a node whose acquire opens and closes it |
| `async` methods or Effects on the node class | An operation, which calls functions returning Effects on the acquire's result |
| `try`/`catch` around a call | A typed failure from `Frond.Failure.Tagged`, caught by tag or left to report |
| A timeout of its own around an acquire's, refresh's, or operation's request | That body's `timeout` option |
| A status such as `"unknown"` returned for a bad answer | A failure that reports |

## Examples

### Choosing the body

`Nickname` is the name a person shows in rooms. Saving a new one is one server call whose answer
is the node's new state: the node's `rename` operation writes it back. The draft being typed is UI state, written at once by
`setDraft` ([Operations](https://frondruntime.dev/docs/work/operations)).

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

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [start.md](references/start.md) | Read first, to declare a node, start a runtime, call an operation, and find the page that owns each call. |
| [why.md](references/why.md) | Read when deciding whether to use Frond, to see what each design choice buys and what it costs. |
| [skills.md](references/skills.md) | Read when an agent writes code on Frond. Install the agent skills, see which skill covers each task, and point an agent without skills at llms.txt. |
| [vocabulary.md](references/vocabulary.md) | Look up a public Frond term, what it means, and the page that owns it. |
| [changelog.md](references/changelog.md) | Read when moving to a newer 1.0 prerelease, to see what changed since the version installed and which changes break code. |

## Another skill applies

- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, or reports and events read in code.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
