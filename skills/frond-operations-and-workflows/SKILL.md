---
name: frond-operations-and-workflows
description: "Use when a Frond node changes state or keeps working: operations and admission, context.update, live bodies and channels, validity and stale values, and workflows over several nodes with recover. For declaring the node itself use frond-nodes; for failures frond-failures-and-cleanup."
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

7. **A node runs one call at a time; `admission` decides what a second
   call of the same operation does.** `"queue"` waits its turn,
   `"reject"` is refused, `"join"` shares the call with the same input,
   and `"latest"` supersedes the calls before it.
   - Admission compares only calls of one operation name, so `send` never
     supersedes `join`.
   - A write through `Realm.update` outside `context.update` shows at once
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
     or the next incarnation.
   - It runs until the incarnation ends; a poll that should pause while
     unwatched wraps itself in Sorus's `Program.whileObserved`.
   - A channel is the object `Frond.Channel.define` answers; two channels
     with one name are distinct, so share the object. A `subscribe` call
     receives from the moment it is made, so a publish before it is lost.

9. **A node whose validity policy is `manual` or `timeBound` declares a
   `refresh`.** Nothing else makes a stale value current, and a
   declaration without one does not compile.
   - A read of a stale value answers the held result at once and starts
     one refresh, which later reads share.
   - A refresh that fails on a stale value holds until the next
     `invalidate`, or under `timeBound` until `staleAfter` has passed, so
     a render loop cannot hammer a failing request.

10. **A runtime runs one workflow at a time, and nothing undoes a step.**
    - `program(runtime, input)` and `recover(cause, runtime, input)` take
      the run's input, and `runtime.workflow(definition, input)` passes it.
      A run of the same definition and an equal input joins one in flight
      or queued; any other queues. Define a workflow once at module level:
      each `Frond.Workflow.define` makes a new definition.
    - The runtime owns the run: a caller that stops waiting leaves it
      running.
    - `recover` runs after the program fails or dies, before the next run,
      and puts right the steps that landed. Callers get the program's
      failure.

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [operations.md](references/operations.md) | Read when a node needs a change that does I/O, to write boxes so they land together and to choose what a second call does. |
| [live.md](references/live.md) | Read when a node keeps a poll, a socket, or a feed running while it is ready, or takes input the host publishes. |
| [validity.md](references/validity.md) | Read when a node's value can go stale and a screen should keep showing it while a refresh fetches again. |
| [workflows.md](references/workflows.md) | Read when work spans several nodes in steps, such as sign-out, or when a step that failed must be put right. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, reports and events, or attaching devtools.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
