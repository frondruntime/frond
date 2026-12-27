# Using Frond: rules for agents

For an agent writing an application on Frond, a runtime of nodes that load,
hold, and change state, built on Effect and on Sorus (`@frondruntime/sorus`),
whose realm and boxes hold every value a node shows. Import the namespace
with `import { Frond } from "@frondruntime/core"`: every call of core is a
member of it, such as `Frond.Runtime.start` and `Frond.Key.structure`. Test
runtimes come from `@frondruntime/core/testing` as `Testing`, and the hooks
from `@frondruntime/react`. The full documentation is at
<https://frondruntime.dev/docs/start>; this page is what to keep in mind
while writing code.

The same rules, split by task, install as agent skills with
`npx skills add frondruntime/frond`.

While the app runs in development, read its runtime through the hub's MCP
tools (`frond-hub`) after each change; "While the app runs" below says how.

Every `@frondruntime` package, Sorus's too, ships its TypeScript source.
Where these rules and the docs leave a question open, read it at
`node_modules/@frondruntime/<package>/src`, whose comments give the reason
for each choice.

## Where each call lives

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

## Which body does the work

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

## Write this instead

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

## The rules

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
4. **A key names one instance; a handle addresses it.**
   - Equal keys name one instance, whatever the order of their fields. A
     key is plain data: the instance keeps a frozen copy, and
     `runtime.handle` throws a `TypeError` for anything else.
   - Taking a handle or watching its `state` makes no instance; the first
     read makes it, and `state` reads `Idle` until then. `state` is a Sorus
     computed value: read it inside a place of the runtime's realm.
   - `handle.read` answers the instance; the acquire's value is its
     `result`.
   - An evict ends the instance's incarnation, and the next read starts a
     new one with its own result and boxes. A held handle keeps addressing
     the key. A read waiting when the evict lands answers `Interrupted`
     with `Evicted`.
5. **A node reads another only through a declared dependency.**
   - Name every dependency with `Frond.Dependency.on(Node)`, or
     `Frond.Dependency.on(Node, key)` for a keyed node, its key built from
     the dependent's own. A helper the bodies share takes
     `Frond.ViewOf<typeof Node>`.
   - Evicting a dependency evicts its dependents. A call through a view
     after that answers `Interrupted` with `Evicted`: a view is pinned to
     the incarnation it was read from.
   - A node that builds a model around another node's result, such as a
     formatter or translations, declares that node and builds the model from
     `context.dependencies`, so an evict ends the owner with its models. A
     model handed to a node without that dependency keeps the old instance.
   - A dependency that fails or dies fails its dependent with
     `DependencyFailed`, and the dependent's body does not run. Handle
     that tag where the dependent is read.
   - A node may read another key of its own class. A path that meets the
     same class and key again is a `DependencyCycle`, a defect raised
     before any body runs.
6. **What two consumers need to differ on goes in the key; what one
   instance loads again goes in its params.**
   - Params are a plain object of plain data. A refresh aims at the whole
     object, never a patch, so a field it omits is not carried over.
   - A refresh changes the value only through the result's boxes, written
     with `context.update`: the result object stays for the incarnation.
     The params and those writes land together when the refresh succeeds. A refresh that fails, is interrupted, or is
     superseded drops the writes and leaves the landed params.
   - A `Model.Schema` result takes a fetched value through
     `Model.decode` outside `context.update` and `write.restore` inside
     it. Do not call `Model.decode` or `Model.restore` inside the recipe. A
     refresh whose recipe calls `Model.restore` ends in `Defect`. A schema
     failure also ends it in `Defect`, with sorus-effect's decode error,
     which has no code.
   - A refresh runs in the node's lane as `latest`: one aimed at the
     params in flight joins it; one aimed elsewhere supersedes it.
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
11. **A failure is a typed value, and a failed acquire stands.**
    - Reads, calls, and dependent acquires answer the same failure and
      start no attempt until `handle.retry` or an evict. Retry the
      dependent that failed with `DependencyFailed`: the retry goes to its
      deepest failed dependencies.
    - Retry transient failures inside the acquire with `Effect.retry`; the
      acquire's timeout bounds all attempts. Put `Frond.Failure.classify`
      outside a retry or a catch that fails again, or it loses its label.
    - An app's error extends `Frond.Failure.Tagged`, whose class names
      its `recovery` and `report`. A defect always reports.
12. **What an acquire opens closes with its incarnation.**
    - A resource added to the acquire's scope closes on an evict or
      `runtime.stop`. Release one opened outside that scope by hand.
    - A live body's scope closes before the acquire's, so live work never
      outlives what the acquire opened.
    - An operation or refresh body's scope closes as the body ends, before
      the caller is answered. A resource that must outlast a call belongs
      in the acquire.
    - A read of a node the runtime stops, and a read after `stop` begins,
      answer `Interrupted` with `Stopped`.
    - A close that runs past its `closeTimeout` is reported as a defect
      with `TimedOut`, and counts as closed: its dependencies, readers, and
      `stop` go on, while its cleanup goes on in the background unawaited.
      Keep finalizers short, and give a slow one its own `closeTimeout`.
13. **The host owns the runtime and the boundaries; the tree receives
    them.**
    - The host starts and stops the runtime and hands it to
      `FrondProvider`; every hook throws without a provider above.
    - The app owns React's `Suspense` for loading and an error boundary
      for what hooks throw. Frond ships neither. A boundary takes the
      node from `handleOf(error)`, runs its `retry`, then resets.
    - On a hot reload, hand the provider the new runtime before stopping
      the old one.
    - Keys and params compare by their text, so an inline key or params
      object needs no memoization. Keep the names and their order in a
      `useNodes` map stable across renders; a list may change.
    - A refresh's failure is not thrown: read `handle.refreshState` to
      show it.
14. **Reports carry no key, params, input, or result, and events only
    the key's text; reporters see only reported failures.**
    - Events carry ids, declared names, and the key's text as `keyText`,
      never params, input, results, or messages; spans carry no key.
      A key cannot hold a `Frond.Sensitive`, so key a node by an opaque
      id, never a secret or personal data.
      `runtime.inspect()` carries the app's values and stays inside the
      process.
    - A reporter receives `report`-class reports only; a `silent` failure
      builds none.
    - A report carries its errors' messages, and `toError` prints the head
      one, which may quote input. Pass `scrub` before sending them on.
    - `stop` does not wait for sinks and reporters: hand each event to a
      buffer the app owns, and flush it after `stop` returns.
15. **Devtools attach in local builds only.**
    - Nothing checks the environment, the names carry the warning, and
      snapshots hold keys, params, values, and failures. `Frond.Sensitive`
      values encode as `"<redacted>"`.
    - Actions run only on node classes passed in `actions.nodes` and
      workflows passed in `actions.workflows`; without them every action is
      refused. Create the tap before the runtime.
    - An agent reads a running app through the hub's tools: `list_runtimes`
      for the `runtimeId`, `read_state` for each `node` and `keyText`, then
      `read_node`, `read_events`, or `search_log`; `call_operation`,
      `refresh`, `invalidate`, `retry`, and `evict` act on it. `list_actions`
      shows what was offered and each input's schema; `open_node` opens an
      instance at a JSON key, and `run_workflow` runs a workflow.
    - To learn what changed a value, attach with `sorus: { writes: true }`
      and search the log with `kind: "write"`. `read_node` with
      `sorus: "deep"` lists each box with its observer count and the paths
      a computed value reads from.

## In a component

- `useNode(Node, key?, params?)` answers the instance, whose value is
  `.result`; it suspends until `Ready` and throws a failed node. After the
  node class come the key, then the params or `Frond.Params.keep`; a node
  with params and no key takes `Frond.Key.none` in the key's place.
- `useNodes({ name: [Node, key?, params?] })` starts every read in one
  render and answers a map; a list of entries answers a list in its order,
  for a parent reading the nodes of its rows. `useNodeRead` answers the
  `Frond.State` without suspending, for a component that shows loading and
  failure itself.
- `useHandle(Node, key?)` answers the handle and watches nothing: pass a
  piece of it to Sorus React's `useValue` to watch it. Call an operation
  from a handler with `Frond.runEffect(handle.operations.send(text))`,
  which never rejects.

## In a test

- `Testing.start({ replace })` starts a runtime for one test; hold it with
  `await using` (TypeScript 5.2 or later, or a Babel plugin), so `stop`
  runs even when an assertion throws.
- `Testing.ready(Original, make)` fakes a node ready with the value `make`
  answers; `Testing.replace(Original, Fake)` runs a fake of the original's
  shape. A fake declares no dependencies; a `ready` fake runs no live
  body, and a `replace` fake runs the live body it declares.
- One fake stands in for everything under the original: none of the nodes it
  depends on is made. `dependencies` is protected: reading another node's
  is a compile error, and past the type check a replaced node throws a
  `TypeError`.
- `Frond.Runtime.start` takes `replace` as `Testing.start` does, for a demo
  or offline mode; `Frond.Runtime.replace(Original, Fake)` makes its
  values, the same function as `Testing.replace`.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that
  starts the runtime, and move time with `TestClock.adjust` to reach a
  timeout. `Testing.settle(runtime)` waits until no work is left.
- Assert on `_tag` and on the outcome, not on a message. A failed read is
  `await Effect.runPromise(Effect.flip(handle.read))`.

## While the app runs

- Attach once, in development, and keep the hub across changes: the app
  dials again after a reload, and every agent session's `frond-hub` reads
  the same runtimes.
- After a change, read the runtime before the code again: `list_runtimes`
  for the `runtime` name and `runtimeId`, `read_state` for each instance's
  `state`, `incarnation`, and `revision`, then `read_node` or
  `search_log` with `kind: "report"` for the one that looks wrong.
- Act as a user would, with the tool, not by editing code to see what
  happens, then read on from the answer's `afterIndex` with `read_events`
  or `read_timeline`.
- The hub shows what the runtime did; a browser or an end-to-end run
  shows what the user sees. Use both where both work. Where a browser
  cannot start, the hub alone still checks the state: say that the
  screen was not checked. When `list_runtimes` lists nothing, ask for
  the page to be opened or reloaded.
- In an end-to-end run, the hub tells a screen problem from a state
  problem: a `Ready` instance holding the right value under a wrong screen
  is the component's fault; a failed one has its report in the log.
  `frond-hub --record <file>` keeps the run, `--replay <file>` reads it
  later.
- A reload starts another runtime under the same name: take its
  `runtimeId` from `list_runtimes` again. A follower whose owner exited
  answers `HubUnreachable`: restart that MCP server.

## When it throws

A read, call, or refresh answers an `Outcome` through `Frond.runEffect`, and
fails with a `ReadError` on the Effect face: `Failed` with the declared
`failure`, `Defect` with what it died of, or `Interrupted` with a reason.
<https://frondruntime.dev/docs/reference/errors> lists every tag and reason.

- `Interrupted` with `Evicted`, `Stopped`, `Superseded`, or `Rejected`: the
  incarnation ended, the runtime stopped, a `latest` call replaced it, or
  `reject` admission refused it.
- `Failed` with `TimedOut`: a body ran past its `timeout`. Raise the
  timeout, or bound the slow step with `Frond.timeout`.
- `Failed` with `DependencyFailed`: a dependency failed; retry the
  dependent.
- `Defect` with `DependencyCycle`: a path of dependencies meets the same
  class and key again.
- `TypeError` from `runtime.handle`: a key that is not plain data.
- `Frond.Outcome.getOrThrow` throws a `FrondError` carrying the outcome.
