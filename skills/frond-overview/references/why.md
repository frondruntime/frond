# Why Frond

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/start/why.md.

Frond is a runtime for the async state of an app: nodes that load data, calls that change it, and the
rules that keep readers from seeing a half-finished change. Each section below names a choice, the
input that breaks the alternative, and the price Frond charges.

## Async work ends with the node that started it

A socket opened by a fetch and never closed outlives the screen that needed it. Frond runs a node's
acquire, operations, live body, and workflows as Effects in the context captured when the runtime
starts. What an acquire adds to its scope closes when its incarnation ends, by an evict or
`runtime.stop`, and `stop` returns once every close has ended or run past its limit. Live work runs in a scope that closes
before the acquire's, and an operation's own scope closes before its caller is answered.

The cost is Effect. A node body is an Effect, a promise enters through `Frond.fromPromise` or `Effect.tryPromise`, and
`effect` is a peer dependency of `@frondruntime/core`. A resource kept outside a node's scope is
the author's to release, and one that must outlast a call belongs in the acquire, not in the call.
[Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)

## State the interface reads is synchronous

An event handler cannot await a runtime to flip a switch. The result of an acquire holds Sorus boxes,
and a handler writes one inside a synchronous `Realm.update` and sees one whole update, the way any
Sorus state behaves. Each acquire makes its own boxes, so a write to a box of an ended incarnation
changes only that box.

The cost is that a direct box write has none of the node's ordering. It runs outside the lane, is not
staged, is not taken back when a later call fails, and marks no validity. A change that must be
ordered against an operation is an operation. The Sorus words used here, realm, box, and update,
are defined in [Sorus's docs](https://sorus.frondruntime.dev/docs/).
[Operations](https://frondruntime.dev/docs/work/operations)

## Dependencies are declared, so eviction knows its reach

If a node could read any other node from inside its body, evicting one would leave no record of who
depended on it. A node declares `dependencies` as a function of its own key, and its bodies receive
views of the incarnations the acquire read through them. A cycle is refused before any of its
acquires runs, and `evict` ends a node and the nodes that depend on it, and nothing else on its own.

The cost is the declaration. A dependency key comes from the dependent's key, so a reach that
depends on something else, such as a value in a result, cannot be expressed. Evicting a dependency
also discards what its dependents loaded, which they load again on the next read.
[Dependencies](https://frondruntime.dev/docs/nodes/dependencies)

## An operation's writes land together

A reader that sees `$joined` flip before `$viewers` has seen a state that never existed. An operation
stages its box writes in a journal stage, `Frond.Journal.stage`, and they land together as the
stage's section succeeds. A section that fails or is interrupted leaves every box as it was. A
stage that landed stays: it records a fact, such as a server write that went through, so a later
failure in the same call does not take it back.

The cost is that a staged write is invisible until landing, even to the body that made it, which
sees the stage only inside a recipe; a stage opened `optimistic` shows its writes while its section
runs, and takes them back if the section fails. Each recipe also runs again as the stage lands, against the
values then present, so a write must be a function of what it reads, not of what it read earlier.
[Operations](https://frondruntime.dev/docs/work/operations)

## Work over several nodes is a workflow with a recovery step

Signing out clears the kept name, then evicts the session, and the app can be closed between the two. A workflow
is an Effect over the handles of the runtime, and a run belongs to the runtime, not to the caller
that started it, so a button that unmounts mid-run does not abandon the run. One run is in flight
per runtime, and when the program fails its `recover` runs before the next run starts.

The cost is that nothing undoes an earlier step. A workflow holds no write, each step lands as it
would outside one, and `recover` is where the author repairs a step that wrote before a later one
failed. A workflow also declares no timeout, so a program that never ends holds every later run of
its runtime until the program bounds its steps with `Frond.timeout`.
[Workflows](https://frondruntime.dev/docs/work/workflows)

## Every body names its timeout

A fetch that hangs holds its node pending for good. Every acquire, refresh, and
operation declares its own `timeout`, a duration or `"unbounded"`, and a declaration that names none
does not compile. A body that runs past it is interrupted, runs its own cleanup, and fails with `TimedOut`,
a typed failure that stands until a retry.

The cost is one line on every body, and a choice about what a number should be.
Work declared `"unbounded"`, such as a sheet waiting on a person, never fails with `TimedOut`.
[Failures](https://frondruntime.dev/docs/failures/failures)
