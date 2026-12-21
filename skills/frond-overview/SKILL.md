---
name: frond-overview
description: "Use first for any work with Frond (@frondruntime/core): where each call lives, the rules every body follows (one runtime per realm, a timeout on every body, writes through context.update), and which skill covers each task. Then load the task's skill, such as frond-nodes or frond-react."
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
   `Frond.Runtime.start`; any other service fails to compile. Its default,
   shared by every runtime in the process, holds no state: a stateless
   production value or a throw naming it.

2. **Every acquire, refresh, and operation names its own `timeout`.** A
   positive finite duration or `"unbounded"`; none is inherited, and a
   missing one does not compile. A live body and a workflow name none:
   bound each of their steps with `Frond.timeout(effect, duration)`, never
   `Effect.timeout`, which fails with no `TimedOut`. The runtime names a
   `closeTimeout` the same way, and an acquire's options may name its own
   in its place.

3. **Write a result's boxes with `context.update`.** Its writes land
   together once the body succeeds, before the caller is answered; a body
   that fails, times out, or is interrupted lands none of them. The recipe
   runs when called and again as the writes land, so keep it a function of
   its `read`.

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
| `Frond.Runtime` | `Frond.Runtime.start` | `failures/lifetime` |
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
| `handle`, by `runtime.handle(Node, key?)` | `handle.state`, `handle.read`, `handle.evict`, `handle.retry`, `handle.operations`, `handle.busy`, `handle.landedAt`, `handle.validity`, and with a refresh `handle.refresh`, `handle.params`, `handle.refreshState` | `nodes/nodes`, `nodes/refresh` |
| `context`, by every body | `context.key`, `context.dependencies`, `context.params`, `context.realm`, `context.result`, `context.update`, `context.publish`, `context.subscribe`, `context.validity`, `context.self` | `work/operations`, `work/live` |
| `@frondruntime/react` | `FrondProvider`, `useRuntime`, `useNode`, `useNodes`, `useNodeRead`, `useHandle`, `Preload`, `handleOf`, `usePublish` | `react/react` |
| `@frondruntime/core/testing` | `Testing.start`, `Testing.replace`, `Testing.ready`, `Testing.settle` | `tools/testing` |
| `@frondruntime/devtools`, `@frondruntime/hub` | the attach and tap functions, `encode`, `Protocol`; the hub's `start`, `follow`, and its tools | `tools/devtools` |

| Task | Call | Skill |
| --- | --- | --- |
| Start a runtime and find the call for a task | `Frond.Runtime.start`, this table | `frond-overview` |
| Declare a node class, its key, and its acquire | `Frond.Node`, `Frond.Key.structure` | `frond-nodes` |
| Read another node inside a body | `dependencies`, `Frond.Dependency.on` | `frond-nodes` |
| Load a node again with other params | `params`, `refresh`, `handle.refresh` | `frond-nodes` |
| Change a node's state | `operations`, `context.update` | `frond-operations-and-workflows` |
| Poll, stream, or publish while a node is ready | `live`, `Frond.Channel.define` | `frond-operations-and-workflows` |
| Mark a value stale and refresh it | `resultValidity`, `context.validity` | `frond-operations-and-workflows` |
| Run steps across nodes, and put right the ones that landed | `Frond.Workflow.define`, `recover` | `frond-operations-and-workflows` |
| Handle a failure, retry a node, or bound a step | `Frond.Outcome`, `handle.retry`, `Frond.Failure`, `Frond.timeout` | `frond-failures-and-cleanup` |
| Close what an acquire opened, or stop the runtime | the acquire's scope, `runtime.stop` | `frond-failures-and-cleanup` |
| Show a node in React | `useNode`, `useNodes`, `useNodeRead`, `handleOf` | `frond-react` |
| Test code on Frond with fakes | `Testing.start`, `Testing.ready`, `Testing.replace` | `frond-testing-and-tools` |
| Report failures, read events, or attach devtools | `Frond.Report`, `runtime.events`, the hub | `frond-testing-and-tools` |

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
- `frond-testing-and-tools`: a test with a test runtime and fakes, reports and events, or attaching devtools.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
