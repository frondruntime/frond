---
name: frond-testing-and-tools
description: "Use when testing code on Frond or watching it run: Testing.start, Testing.replace, Testing.ready, the test clock, reporters and sinks, runtime.events and runtime.inspect, devtools, the hub, and the agent skills. For the failures a report describes use frond-failures-and-cleanup."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond testing, reports, and devtools

Tests and observes a runtime: test runtimes with fakes and a test clock, reports and events, and the devtools an agent attaches in development.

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

## Rules

14. **Reports carry no key, params, input, or result, and events only
    the key's identity text; reporters see only reported failures.**
    - Events carry ids, declared names, and the key's `identity` text,
      never params, input, results, or messages; spans carry no identity.
      A key cannot hold a `Frond.Sensitive`, so key a node by an opaque
      id, never a secret or personal data.
      `runtime.inspect()` carries the app's values and stays inside the
      process.
    - A reporter receives `report`-class reports only; a `silent` failure
      builds none. Pass `scrub` to clean strings a report built from
      params.
    - `stop` does not wait for sinks and reporters: hand each event to a
      buffer the app owns, and flush it after `stop` returns.

15. **Devtools attach in local builds only.**
    - Nothing checks the environment, the names carry the warning, and
      snapshots hold keys, params, values, and failures. `Frond.Sensitive`
      values encode as `"<redacted>"`.
    - Actions run only on node classes passed in `actions.nodes`; without
      it every action is refused. Create the tap before the runtime.

### In a test

- `Testing.start({ replace })` starts a runtime for one test; hold it with
  `await using`, so `stop` runs even when an assertion throws.
- `Testing.ready(Original, make)` fakes a node ready with the value `make`
  answers; `Testing.replace(Original, Fake)` runs a fake of the original's
  shape. A fake reads no dependencies and runs no live body.
- Provide `TestClock.layer()` from `effect/testing` around the Effect that
  starts the runtime, and move time with `TestClock.adjust` to reach a
  timeout. `Testing.settle(runtime)` waits until no work is left.
- Assert on `_tag` and on the outcome, not on a message.

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [testing.md](references/testing.md) | Read when writing a test for nodes: starting a test runtime, standing a fake in for a node class, moving time, and waiting for work to end. |
| [observability.md](references/observability.md) | Read when a runtime's work and failures must reach a log, a tracker, or a tool, or when a running graph must be inspected. |
| [devtools.md](references/devtools.md) | Read when an agent should inspect or act on a running development runtime, or when a test or script runs a hub. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
