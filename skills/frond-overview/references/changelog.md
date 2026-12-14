# Changelog

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/changelog.md.

Sections: 1.0.0-alpha.2, 1.0.0-alpha.1, 1.0.0-alpha.0.

During the alpha, a release may break code. Each change below says what an app writes now; the
pages it links show the current API, with no migration guide.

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
