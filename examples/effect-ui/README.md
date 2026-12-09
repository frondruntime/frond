# Frond inside Effect UI

A proof of concept: Frond 1.0's core, with no React, rendered by
[Effect UI](https://ui.effect.website), the Elm Architecture renderer for Effect. One keyed node
with an acquire and an operation, a page that shows it, and an evict that closes the node's scope
and acquires it again.

It stands outside the workspace, with its own install, because Effect UI asks for a newer Effect
than this repository pins.

## Run it

```sh
cd examples/effect-ui
bun install
bun run test       # plays the app on Effect UI's test host, every Layer real
bun run typecheck
bun run dev        # serves index.html on http://localhost:3000
```

Effect UI is not on npm. `package.json` installs the
[pkg.pr.new](https://pkg.pr.new/~/Effect-TS/ui) snapshot of `Effect-TS/ui` at commit `9a74c82`
(2026-12-01), as Effect UI's README says to.

## The wiring

Frond's handle reads, operations, and evicts are Effects, so Effect UI calls them with no adapter.
The pieces are in `src/`:

- `FrondRuntime.ts`: a `Context.Service` holding the runtime. Its Layer makes a realm with
  `Realm.scoped()`, starts the runtime, and adds `runtime.stop` as a finalizer.
- `main.ts`: the entry module provides that Layer beside the mount, as it would an HTTP client:
  `BrowserHost.mount(App, {}, root).pipe(Layer.provide(FrondRuntime.layer), Layer.launch)`.
- `CounterPanel.ts`: an Effect UI `Command.Service` calls `handle.operations.increment()`, and
  another calls `handle.evict`. Each captures `FrondRuntime` in its `toLayer`, as Effect UI's own
  commands capture a service.
- The page sees state through a `Query.StreamService`. Each round of the stream reads the handle,
  follows the count box with `Program.changes`, and ends when `handle.state` leaves that
  incarnation. The next round's read acquires a new one. An operation's box write therefore
  reaches the page with no invalidation, and an evict shows as a reload.

No Frond API changed.

## What it showed

- **It works.** The test host play and a run in Chromium both show the count load, rise with
  each `Increment`, and drop to `0` after `Evict`, with the journal reading `acquired a`,
  `closed a`, `acquired a`. Closing the Layer stops the runtime, which closes the second
  incarnation.
- **Versions.** Effect UI's peer is `effect ^4.1.4`, and it is built against 4.1.6. Frond's
  packages admit `>=4.1.0 <5.0.0`, so the ranges overlap, but this repository's own pin, 4.1.2, is
  below Effect UI's floor. The example pins 4.1.6. Effect UI ships its TypeScript source and checks
  it with TypeScript 7: under TypeScript 6.0.3 its `Component.ts` fails with "Type instantiation is
  excessively deep", so the example checks with 7.0.2.
- **Bun's types.** `@types/bun` redeclares DOM types such as `EventTarget`, and Effect UI's
  source fails against them, so the type check leaves Bun's types out and declares the two
  `bun:test` calls the test uses (`test/bun-test.d.ts`).
- **A result is not a query value.** A Frond result holds Sorus boxes, and Effect UI wants every
  query value to be Schema data it can log, serialize, and hydrate. The query answers plain data
  projected from the boxes, and the stream is the bridge between the two kinds of reactivity.
- **Where to provide the runtime.** Effect UI has the component that owns a stateful service
  provide it with `Component.provide`. Done that way, under Effect UI's `TestHost`, the test hung
  at unmount: Frond's scheduler captures the Effect scheduler it starts under, which inside a
  component's Layer is the test host's queue, and nothing drains that queue while the Layer
  closes, so `runtime.stop` waits forever. Provided at the entry, the runtime runs on the default
  scheduler and stops cleanly. In the browser Effect UI keeps the caller's scheduler, so the
  component form may work there; that was not run.
- **A stop that answers early (Frond).** `runtime.stop` answers before its last job, which writes
  the closed state, has run. A realm disposed right after the stop, as `Realm.scoped()` does when
  the Layer closes, refuses that write, and Frond logs `a defect no call answers` with
  `Realm.update cannot start in the disposed realm`. The test logs it twice. It reproduces in
  plain Frond with no Effect UI: start, read one node, stop, dispose the realm.
