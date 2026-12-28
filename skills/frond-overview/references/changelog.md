# Changelog

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/changelog.md.

Sections: Since 1.0.0-beta.2, 1.0.0-beta.2, 1.0.0-beta.1, 1.0.0-beta.0, 1.0.0-alpha.2, 1.0.0-alpha.1, 1.0.0-alpha.0.

During the alpha and the beta, a release may break code. Each change below says what an app writes now; the
pages it links show the current API, with no migration guide.

## Since 1.0.0-beta.2

- Frond skips `1.0.0-beta.3`: this release is `1.0.0-beta.4`, so Frond and Sorus share a version
  number.
- The hub's `read_node` takes `sorus: "deep"`, which shows each Sorus box, computed value, atom, and
  collection in a node's value with its path, readers, dependencies, the paths of those
  dependencies, and stages.
  [Devtools](https://frondruntime.dev/docs/tools/devtools)
- An attachment made with `sorus: { writes: true }` sends each Sorus update to the hub's log, where
  `search_log` with `kind: "write"` shows what it changed, before and after. `list_runtimes` shows
  `writes`. `sorus.shape` is now optional. [Devtools](https://frondruntime.dev/docs/tools/devtools)
- **Breaking.** The hub shows the realm a Sorus model holds as `{ "_tag": "EncodedRealm" }`, where
  it wrote out Sorus's internals. [Devtools](https://frondruntime.dev/docs/tools/devtools)
- **Breaking.** A follower's read answers `HubUnreachable` when the hub it follows stops while
  answering it, where it answered `HubAnswerUnreadable`.
- **Breaking.** A hand-built `Protocol.Hello` needs `writes`, and a switch over every member of
  `Protocol.AttachMessage` needs `Written`. [Devtools](https://frondruntime.dev/docs/tools/devtools)
- **Breaking.** A node instance's `dependencies`, also as `view.node.dependencies`, is protected:
  reading it from outside the node's class no longer compiles. `this.dependencies` in the class and
  `context.dependencies` in a body work as before. [Dependencies](https://frondruntime.dev/docs/nodes/dependencies)
- **Breaking.** The hub can open an instance, at a key it chooses, of any class in `actions.nodes`,
  which acquires it. Offer only classes the hub may acquire. [Devtools](https://frondruntime.dev/docs/tools/devtools)
- The hub has `list_actions`, `open_node`, and `run_workflow`, and an attachment takes
  `actions: { workflows }`; `actions.nodes` is now optional. `read_node` shows the input of each
  operation of an offered class. [Devtools](https://frondruntime.dev/docs/tools/devtools)
- **Breaking.** A hand-written `HubReads` needs `listActions`, and a switch over every member of
  `Protocol.Action` needs `OpenNode` and `RunWorkflow`.
- `handle.revision` counts how many times a node's value or part of it has landed, and an
  operation reads it as `context.revision` as its body starts, to refuse work made against an older
  value. `runtime.inspect()` and `read_state` show it. [Operations](https://frondruntime.dev/docs/work/operations)
- A refresh may be handed a function of the landed params,
  `handle.refresh((landed) => ({ ...landed, page: landed.page + 1 }))`, and `handle.aimedParams`
  reads the params the newest refresh in flight aims at. [Params and refresh](https://frondruntime.dev/docs/nodes/refresh)
- **Breaking.** A hand-written object typed as a handle now needs `revision` and `aimedParams`, and
  a function typed as a refresh call must accept a function of the landed params.
- `Frond.Operation` and `Frond.Workflow.define` take an optional `input`, an Effect `Schema`: a
  call whose input fails it dies before it takes a turn, the call's input takes the schema's type
  even when the body does not read it, and the hub shows it and decodes its JSON with it. [Operations](https://frondruntime.dev/docs/work/operations), [Workflows](https://frondruntime.dev/docs/work/workflows)
- A line that a body logs carries the ids of its work as log annotations, such as
  `frond.runtime.id`, `frond.node`, and `frond.job`, never the key.
  [Observability](https://frondruntime.dev/docs/tools/observability)
- A new page, Developing with an agent, sets up the hub for a coding agent and shows the reads and
  actions to make after each change and in an end-to-end run. The new agent skill `frond-hub`
  carries it, and `frond-testing-and-tools` no longer covers devtools.
  [Developing with an agent](https://frondruntime.dev/docs/start/agent), [Agent skills](skills.md)
- The hub's setup for Claude Code is `claude mcp add --scope project frond -- bunx --no-install frond-hub`,
  which needs no global install. [Developing with an agent](https://frondruntime.dev/docs/start/agent)
- Sorus moves to `1.0.0-beta.4`: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are peers
  at exactly `1.0.0-beta.4`, installed with `@next`. The state machine recipe uses
  `@frondruntime/sorus-machine` at the same version. [Recipes](https://frondruntime.dev/docs/work/recipes)

## 1.0.0-beta.2

- Sorus moves to `1.0.0-beta.2`: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are
  peers at exactly `1.0.0-beta.2`, installed with `@next`. The state machine recipe uses
  `@frondruntime/sorus-machine` at the same version. [Recipes](https://frondruntime.dev/docs/work/recipes)
- An operation body writes its node's result through `Frond.Journal`:
  `Frond.Journal.stage((stage) => section, { optimistic })` opens a Sorus stage around a section,
  and `Frond.Journal.update(stage, (read, write) => …)` writes into it. A stage lands, with the
  validity word said in it, as its section succeeds, and stays landed whatever the call does after;
  a section that fails, dies, or is interrupted drops it. A stage inside another lands into it.
  `Frond.Journal.invalidate` and `Frond.Journal.confirm` go into the innermost stage, or apply at
  once outside any. A write without a stage fails to compile with `Cannot find name 'stage'`.
  [Operations](https://frondruntime.dev/docs/work/operations), [Errors](https://frondruntime.dev/docs/reference/errors#compile-errors)
- An operation marks its own node stale after a server write that may have gone through with
  `Effect.ensuring(Frond.Journal.invalidate)` outside any stage: the word stays when the request
  fails, dies, times out, or loses its caller. A separate acting node is no longer needed for
  that. [Server data](https://frondruntime.dev/docs/work/server-data)
- `Frond.Operation` takes `defects: "opaque"` too, as the other bodies do.
  [Observability](https://frondruntime.dev/docs/tools/observability)
- **Breaking.** `Frond.Acquire` answers an `opaque` field, so a structural `NodeBehavior.acquire`
  written without `Frond.Acquire` no longer compiles: build it with `Frond.Acquire(body, options)`.
- **Breaking.** `OperationContext` has no `update`. Wrap each write, and the server call whose
  result it records, in `yield* Frond.Journal.stage((stage) => Frond.Journal.update(stage, recipe))`;
  a body whose writes span several awaits returns `yield* Frond.Journal.stage((stage) =>
  Effect.gen(…))`. Refresh and live bodies keep `context.update`.
- **Breaking.** `Frond.Operation` takes no `optimistic` option: pass `{ optimistic: true }` to
  `Frond.Journal.stage`. [Optimistic operations](https://frondruntime.dev/docs/work/optimistic)
- **Breaking.** An operation's `context.validity` holds only `state`: say `Frond.Journal.invalidate`
  or `Frond.Journal.confirm`. The `OperationValidity` type is removed. [Validity](https://frondruntime.dev/docs/work/validity)
- **Breaking.** A call's writes no longer land all at once as it settles. Each stage lands as its
  section ends, so a stage whose section succeeded stays even if the call then fails, times out,
  is superseded, or loses its last caller; an open stage is dropped when the call ends early or
  its incarnation ends.
- **Breaking.** An optimistic stage whose section fails is taken back as it fails, not when the
  call settles. An optimistic stage that stopped showing, because its recipe threw over a newer
  value, owns the call's answer, a defect, even when the body then succeeded.
- **Breaking.** A recipe that throws as its stage lands drops the stage and reaches only the call,
  as a defect, not the realm's `onError`. A throw as the realm changes under a shown stage still
  reaches `onError` too. Under `defects: "opaque"` the call answers its sealed defect instead.
- **Breaking.** A refresh that a landed `Frond.Journal.invalidate` starts on a watched node runs
  once the operation's body ends, and can run before the caller's own code hears the answer.
- A write from a fiber a section forked and did not join, made after the section returned, is a
  defect of that fiber and is reported. [Errors](https://frondruntime.dev/docs/reference/errors#errors-a-call-throws)
- `Frond.Acquire`, `Frond.Refresh`, and `Frond.Live`'s new second argument, `LiveOptions`, take
  `defects: "opaque"`: a defect that ends the body reaches reports, spans, logs, devtools, and the
  caller as one error naming the node and the body, such as `Vault.acquire crashed`, with no text
  from the original. A defect the body forwards from a call it made keeps the called node's own
  report and text. [Observability](https://frondruntime.dev/docs/tools/observability)
- `failureOf(error)` in `@frondruntime/react` answers the `Failure`, `Defect`, or `Interrupted`
  outcome a hook threw, for an error boundary's fallback. [React](https://frondruntime.dev/docs/react/react)
- A runtime from `Frond.Runtime.start` is `AsyncDisposable`: `await using` runs `stop`.
  [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)
- **Breaking.** An object typed as `Frond.Runtime`, such as a facade over it, now needs
  `[Symbol.asyncDispose]`.
- **Fix.** An acquire, refresh, or operation body that awaits a call or a refresh of its own node
  dies at once with a defect naming the body and what it awaited. It waited for good, or until its
  timeout, behind itself. A fiber such a body forks is refused the same way, even one that
  outlives the body.
- **Fix.** `stop` starts its shutdown even when a step before it throws. Such a throw left the
  runtime `Stopping` for good, and every later `stop` waited forever.
- **Fix.** A caller that leaves while its call settles no longer interrupts that call.
- **Fix.** A devtools hub request takes only an answer of the kind it asked for, so a state read
  no longer answers an empty list.

## 1.0.0-beta.1

- Sorus moves to `1.0.0-beta.1`: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are
  peers at exactly `1.0.0-beta.1`, installed with `@next`.
- `Frond.Runtime.start` takes `replace`, as `Testing.start` does, so an app can run a fake in a
  node's place for a demo or offline mode. `Frond.Runtime.replace(Original, Fake)`
  on the main entry makes one item of that list; it is the same function as `Testing.replace`.
  A fake takes no dependencies and stands in for everything under the original.
  [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)
- **Breaking.** On a replaced node whose original declares dependencies, reading a name from
  `dependencies` now throws a `TypeError` naming the replacement, and so does listing or copying
  that record, under `Testing.replace` and `Testing.ready`. It was an empty object. The instance no
  longer has `dependencies` as its own property, so its keys, its JSON, and a spread copy leave it
  out. [Testing](https://frondruntime.dev/docs/tools/testing)
- **Breaking.** An object typed as `typeof Frond.Runtime`, such as a facade over it, now needs
  `replace`.
- **Breaking.** A union of fakes, or of originals, now type-checks in `replace` only when every
  member fits.
  [Testing](https://frondruntime.dev/docs/tools/testing)
- **Fix.** A span of acquire, operation, refresh, live, close, workflow, or recovery work that
  succeeds ends with no value: an app's tracer no longer receives the node, a body's result, or how
  a close ended, which `CloseEnded` carries.
  [Observability](https://frondruntime.dev/docs/tools/observability)

### Added

- Refresh bodies can read live result validity through `context.validity.state`. A paging refresh
  can reload every page when the result is stale. A time-bound value (`resultValidity: { policy:
  "timeBound", staleAfter }`) becomes `Stale`, from expiry, only after a read notices that
  `staleAfter` has passed; until then the refresh body reads `Current`.
  [Params and refresh](https://frondruntime.dev/docs/nodes/refresh)

### Changed

- A handle's and an operation body's `validity.state` are now read-only projections, so Sorus
  snapshots and update records no longer store validity values. [Validity](https://frondruntime.dev/docs/work/validity)

## 1.0.0-beta.0

Published to npm under the `next` tag. Frond, Sorus, and Sorus Form now share one version: the
feature set is the one meant for 1.0, and a beta may still break code, each break listed here.

- Sorus moves to `1.0.0-beta.0`: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are
  peers at exactly `1.0.0-beta.0`, installed with `@next`.
- **Breaking.** Sorus's `write.modify` throws `sorus/modify-in-place` when a recipe changes a class
  instance it holds uncopied, such as an Effect `Schema.Class` instance inside a box's value.
  Assign a new instance at its key instead.
- The forms page moves to Sorus Form `1.0.0-beta.0`, which declares a field's start in
  `Form.field(schema, { initial })` and makes a form only with `make`. [Forms](https://frondruntime.dev/docs/react/forms)

- **Clarification.** When two nodes run optimistic operations, the later stage can read the
  earlier stage's pending writes. At commit the recipe replays against confirmed values and
  the call's own earlier writes. [Operations](https://frondruntime.dev/docs/work/operations)

- `frond-hub --record <file>` has the hub that owns the port write its session to a file, and
  `frond-hub --replay <file>` serves that recording's reads on stdio without binding a port. An
  action with a stale `runtimeId` answers `RuntimeDetached` when no runtime is attached under the
  name, and `RuntimeReplaced` only while another one is. [Devtools](https://frondruntime.dev/docs/tools/devtools),
  [Error catalogue](errors.md)

- **Breaking.** An instance has no ordinal: events, reports, spans, log annotations and
  `runtime.inspect()` drop `instance`, and name an instance by `node` and `keyText`. Incarnation
  and job numbers are unique in a runtime and rise, though not by one. `runtime.inspect()` lists
  only the instances not at rest, in the order each last left rest. The devtools protocol is
  version 2, so a version 1 peer is refused, and the hub's tools take `node` and `keyText` where
  they took `instance`. [Observability](https://frondruntime.dev/docs/tools/observability), [Devtools](https://frondruntime.dev/docs/tools/devtools)

- An evict that no read waits through brings the node to rest: it keeps nothing of that life, and
  the next read starts a new incarnation with the key's first params. A read, call or refresh
  issued while the evict's close runs waits for it, and the node acquires again as the close ends.
  [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- **Breaking.** A reader or caller that leaves is no longer answered, and the `Withdrawn` reason
  is gone: Frond no longer answers `Aborted` for a caller that left; it comes from
  `Frond.runEffect`'s aborted signal, or from an Effect that interrupts itself. The node owns its
  acquire and its refreshes, so they run to their end whoever leaves, and a refresh nobody waits
  on still lands. The callers of an operation own it together: it ends when the last of them
  leaves, and a call whose caller left before it landed writes nothing. A late call whose caller
  already left only joins a running call of its name and input; it never queues, supersedes or
  starts a body. [Operations](https://frondruntime.dev/docs/work/operations), [Error catalogue](errors.md)

- `handle.retry` during the close of the failed attempt starts the new one as that close ends,
  where it waited for the next read. [Failures](https://frondruntime.dev/docs/failures/failures)

- A call whose body failed and whose finalizer then died answers its callers with the body's
  failure, where it answered a `Defect`; the finalizer's defect is logged. A defect no answer
  holds is logged, such as an acquire's that its readers all left. A refresh that interrupted
  itself has its `frond/defect` report with or without a caller. [Failures](https://frondruntime.dev/docs/failures/failures)

- Once `runtime.stop` begins, every read, call and refresh answers `Stopped`, also from a caller
  answered by the shutdown itself, and `stop` answers after the callers of a call its close gave
  up on. A handle kept past `stop` reads the key's first params. [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)

## 1.0.0-alpha.2

Published to npm under the `next` tag.

- Sorus moves to 0.4.0: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are peers at
  exactly `0.4.0`, so an app installs that version beside Frond.

- A key given as a tuple is checked position by position, and a union inside a key's field or
  element, or one given to a hook beside params, is checked member by member: a member with a field
  the key type does not declare no longer compiles. [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- A refresh of a stale value that interrupts itself holds as a failed one does, with a `Defect`
  refresh state, where a watched node started it again at once, without end.
  [Validity](https://frondruntime.dev/docs/work/validity)

- An evicted instance that a read, call or refresh acquires again, then leaves before that
  acquire ends, is destroyed once the acquire's close ends, where it stayed `Idle`.
  [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- A refresh handed other params on an `Idle` node, or on one whose evict's close runs, behind a
  read, call or refresh issued before it, runs in the lane once the acquire lands, so that request
  sees the params it was issued under, where the refresh set its params at once. One aimed at the
  params that acquire fetches with shares it, as before.
  [Params and refresh](https://frondruntime.dev/docs/nodes/refresh)

- Reads and calls keep the order they were issued in across an evict, one a Sorus watcher issues
  included, and the newer of two refreshes lands. A read, call or refresh issued after the
  evict and before the evicted instance is gone acquires it again, the same `instance` at its next
  incarnation with its params, where it met a new instance with the key's first params. One
  waiting when the evict lands answers `Interrupted` with `Evicted`, as before. [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- **Breaking.** An operation body's `context.validity.invalidate` takes effect as the call lands,
  with its staged writes, as `confirm` already did, and the body's last word wins; a call that
  fails, is interrupted or superseded, or loses its callers marks nothing. To mark a node stale
  after a failed call, the caller runs `handle.validity.invalidate`.
  [Validity](https://frondruntime.dev/docs/work/validity)

- **Breaking.** A `Frond.Failure.classify` wrap inside an `Effect.retry` no longer reaches what
  the retry gives up with, for an error object as already for a string, and a wrap's label stays
  with the occurrence it met: the same error object failed with again, with no wrap, reads its
  class's own classification, as does one a `catch` fails with again. Put the wrap around the
  complete retry or catch.
  [Failures](https://frondruntime.dev/docs/failures/failures)

- **Breaking.** Events, `runtime.inspect()` and the hub's `read_state` carry an instance's key text
  as `keyText`, where they carried it as `identity`. A sink or a tool reads `event.keyText`.
  [Observability](https://frondruntime.dev/docs/tools/observability)
- A key is refused with a `TypeError` naming where when it holds a field that is not enumerable,
  nests arrays and objects deeper than 32 levels, or its key text is longer than 2,048 characters.
  An operation input with a field that is not enumerable is the caller's own value, compared by
  identity. A key type of `never` no longer compiles. [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- **Breaking.** A key given to `runtime.handle`, `Frond.Dependency.on`, `useNode`, `useNodeRead`,
  `useHandle`, `useNodes` or `Preload` with a field its node's key type does not declare no longer
  compiles, from a variable or a spread as from a literal: every field names the instance, so such a key
  named a second instance. Pass the key's own fields. A helper generic over a key type, such as
  `<T extends Frond.KeyOf<typeof Shop>>(key: T)`, takes `Frond.KeyOf<typeof Shop>` itself. [Nodes](https://frondruntime.dev/docs/nodes/nodes)

- An operation may declare `optimistic: true` among its options: the writes its body makes with
  `context.update` show to every read at rest while the body runs, and land or are taken back as
  the call ends, for an optimistic change. A recipe reads the values the realm holds, under its own call's
  earlier writes, never another call's optimistic writes. A call waiting for the lane shows nothing until its body runs.
  [Operations](https://frondruntime.dev/docs/work/operations)
- A caller of an operation or a refresh that an evict or a stop ends is answered once the body's
  finalizers have run, as on every other end, not as the evict steps. A finalizer that runs past
  the close limit has its callers answered at the limit. A handle's `busy` stays true until such a
  body has released, also when every caller left it. [Operations](https://frondruntime.dev/docs/work/operations)
- **Breaking.** `Frond.Key.structure` takes no projection: every field of a key names the instance,
  so keys that differ in any field name two instances. A field that should not name an instance of
  its own moves to `params`. A cycle made through keys is now always refused, and `stop` returns.
  [Nodes](https://frondruntime.dev/docs/nodes/nodes)
- `useNodes` and `Preload` start every entry's read before they throw a failed entry's failure,
  so a row after a failed one acquires in the same render. [React](https://frondruntime.dev/docs/react/react)
- A sink or a reporter written as a class receives its events and reports: the runtime calls
  `receive` on the reader. [Observability](https://frondruntime.dev/docs/tools/observability)
- A workflow program that interrupts itself has a `frond/defect` report, which its callers find
  through `Frond.Report.from`. A recover that interrupts itself has one too, delivered to the
  reporters; its callers are answered with the program's exit. [Observability](https://frondruntime.dev/docs/tools/observability)
- A workflow program that dies with a call's `report`-class failure, as `Effect.orDie` makes,
  files no second report: its callers find the call's. One that dies with a `silent` or `expected`
  failure, like a body that does, has a `frond/defect` report of its own.
  [Observability](https://frondruntime.dev/docs/tools/observability)
- A live body that dies with a call's `report`-class failure files no second report.
  [Observability](https://frondruntime.dev/docs/tools/observability)

## 1.0.0-alpha.1

Published to npm under the `next` tag.

- Sorus moves to 0.3.2: `@frondruntime/sorus`, `sorus-effect`, and `sorus-react` are peers at
  exactly `0.3.2`, so an app installs that version beside Frond.
- **Breaking.** The `failures` option leaves `Frond.Acquire`, `Frond.Operation`, and
  `Frond.Refresh`. An app's error extends `Frond.Failure.Tagged` or `Frond.Failure.SchemaTagged`,
  which take its classification as a required argument, and an error the app does not own is
  classified by `Frond.Failure.classify` around the call that fails with it.
  [Failures](https://frondruntime.dev/docs/failures/failures)
- **Breaking.** `TimedOut` from a body's own `timeout` is classified `retry` and `report`, with no
  override. [Failures](https://frondruntime.dev/docs/failures/failures)
- **Breaking.** The operation, refresh, and live contexts lose their `node` field. A body reaches its
  own instance's members with `context.self<Room>()`, naming its class, and may answer any member
  with no cast. A dependency view's `node` stays. [Operations](https://frondruntime.dev/docs/work/operations)
- **Breaking.** A `dependencies` function is written inside `Frond.Dependencies((key) => ...)`, and
  a `params` function inside `Frond.Params((key) => ...)`. A bare function is refused at its line
  by a message naming the helper. [Dependencies](https://frondruntime.dev/docs/nodes/dependencies),
  [Params and refresh](https://frondruntime.dev/docs/nodes/refresh)
- A body of the wrong shape, such as an operation body that is not a generator, is refused by name
  where the class is first used, at `runtime.handle` or `Frond.Dependency.on`.
- `runtime.stop` answers only once its last job has run, and Frond writes nothing to the realm
  after it answers, so the host may dispose the realm at once, as `Realm.scoped()` does.
  [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)
- A read, call, or refresh begun through a handle once `runtime.stop` began answers `Interrupted`
  with `Stopped` without reaching its node. [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)

## 1.0.0-alpha.0

The first 1.0 release: Frond rebuilt on Sorus and Effect. Published to npm under the `next` tag;
0.x stays `latest`.
