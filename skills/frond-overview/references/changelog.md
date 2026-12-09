# Changelog

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/changelog.md.

During the alpha, a release may break code. Each change below says what an app writes now; the
pages it links show the current API, with no migration guide.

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
