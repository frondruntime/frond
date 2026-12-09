# Guarantees

What an app can count on when it uses Frond the supported way: nodes written as Effects, reached
through the runtime and their handles, with every resource held in a node's scope. This is the
golden path. The design aims at it and the tests check it in normal use. Outside it, such as code
that keeps a resource outside a node's scope, or that calls the runtime from inside its own
shutdown, or stops the runtime from inside one of its own nodes' bodies, Frond does its best and
this page makes no claim.

A normal-shaped repro that makes a sentence of this page false is a bug. Anything else is
classified by the golden-path ruling in `docs/decisions.md`.

Built so far: the kernel (`packages/core/src/kernel/`), the per-node state machine with its lane,
readiness, fences, and eviction cascade; and the runtime's acquire, `read`, `evict`, `retry`,
`stop`, operations under each of the four admissions, node keys, the destroy of an evicted instance
nothing waits on, params and refresh, and
dependencies with their cascade (`packages/core/src/runtime/`, `packages/core/src/operation.ts`,
`packages/core/src/params.ts`, `packages/core/src/refresh.ts`, `packages/core/src/dependency.ts`),
a node's live body (`packages/core/src/live.ts`), channels (`packages/core/src/channel.ts`,
`packages/core/src/runtime/channels.ts`), and the runtime's events with their sinks
(`packages/core/src/event.ts`, `packages/core/src/runtime/events.ts`), and the spans of its work
with the runtime's id (`packages/core/src/runtime/spans.ts`), and `runtime.inspect`
(`packages/core/src/runtime/inspection.ts`);
workflows (`packages/core/src/workflow.ts`, `packages/core/src/runtime/workflows.ts`);
`Outcome` with `Frond.Outcome.getOrThrow` and `Frond.Outcome.all`
(`packages/core/src/outcome.ts`); declared timeouts (`packages/core/src/timeout.ts`); failure
reports, `Frond.Report` with `from`, `toError` and `tags`, filed for an acquire, a call, a
refresh, a live body, a close and a workflow, and delivered to `RuntimeOptions.reporters`
(`packages/core/src/report.ts`, `packages/core/src/runtime/reports.ts`); the promise face, `Frond.runEffect`
(`packages/core/src/promise.ts`); `Frond.Sensitive` (`packages/core/src/sensitive.ts`); and the
React adapter's `FrondProvider`, `useNode`, `useNodes`, `useNodeRead`, `useHandle`, `usePublish`,
`Preload`, and `handleOf`, which finds the handle of the node a hook threw for, so a boundary's
fallback can retry it (`packages/react/`); and the app's side of headless devtools,
`ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, which streams a runtime's events to a
hub and answers its snapshot requests (`packages/devtools/`); and the devtools hub, one process that takes attachments and serves them
to agents through seven read-only MCP tools and five write tools that act through a handle, only
on the node classes the app offered at attach (`packages/hub/`); and the test harness,
`Testing.start`, `Testing.replace` and `Testing.ready` from `@frondruntime/core/testing`
(`packages/core/src/testing.ts`, `packages/core/src/testing/`).

## One change at a time

Each node runs one acquire or operation at a time, and the next call meets it as its admission says:
`queue`, `reject`, `join`, or `latest`, and joins only a call made with the same input. Each
admission meets only calls of its own name: `reject` refuses while a call of its name is in flight,
and otherwise queues behind whatever else runs, such as a refresh. A Sorus box
in a node's result is written directly through `Realm.update`, outside that turn, by a method on
the result or by code outside the runtime, such as a UI event handler. Such a write is normal use
and has what Sorus promises, one `update` seen whole, and nothing of the lane: it is not ordered
against an operation, not staged, not taken back, in no event, and marks no validity. A write
that must be ordered against an operation is an operation.

## Reads wait for a ready value

A read answers with a value once the node is `Ready`, and reads of the same pending node share one
acquire. When every reader stops waiting, the attempt is abandoned and the node goes back to
`Idle`. A `Ready` node with no readers stays `Ready`.

## Changes appear whole

An acquire's result becomes visible in one commit, so a consumer sees the node before it or after
it, not halfway. The result is then fixed: an operation, or a method on the result, changes the node through the result's boxes,
and Sorus makes the writes of one `update` visible together the same way.

The boxes an operation body writes with `ctx.update` are staged: they land together, with the
validity the body marked, as the call succeeds, before its caller is answered, and a call that
fails, times out, is interrupted or superseded, that every caller left (a refresh excepted: it
serves every read of the value), or whose incarnation ends
leaves every box as it was, and its validity mark with them, even when its body succeeded before
the interrupt reached it. The body does not see those writes outside its recipes, and each recipe
runs again as its stage lands, so it is a function of its `read`. A `ctx.update` that work the body
forked makes after the body ended does nothing. A write through a method on the result is not
staged: it shows at once, and stays whatever the call does after it.

## A handle shows work in flight and when its value landed

A handle's `busy` is true through an acquire, from a call's or a refresh's admission to its settle,
and while readers wait through a close, and false otherwise, a failed node included. Its `landedAt`
is when the value it holds landed, by its acquire or by a refresh that landed, read from the
runtime's Effect `Clock`, each stamp later than the one before; an operation lands nothing, and a
node with no value reads `undefined`. Both are written in the same Sorus `Realm.update` as `state`, so a
watcher of either sees them agree with it.

## Stale work does not land

A result commits only while the incarnation that produced it is current. After an evict, the old
acquire's late result is dropped, and the next read starts a new incarnation with new boxes, so a
write to a box of an ended incarnation changes only that box.

## A key names one instance

Every node declares its key. A node declared with `Key.singleton()` has one instance per runtime,
and a node declared with `Key.structure` has one per key identity. Two keys that hold the same
data name the same instance, however each was spelled, and so do two keys whose projection answers
the same data; the key that made the instance is the one its bodies read. A later write to the
object a key was given as changes nothing the instance reads.

An evicted instance is destroyed once it is `Idle` with nothing waiting on it, after the close of
the incarnation the evict ended, if any: the runtime holds nothing of it. A read that leaves before
its acquire ends destroys nothing; an evict after it does.
The key's next read, call, refresh or dependent's acquire makes a new instance, at a new ordinal,
from its first incarnation and its key's first params.

A handle is an address, the node and its key. Taking one with `handle` makes no instance, and
neither does reading or watching it: it reads the instance its key has, `Idle` with its key's first
params while there is none, and follows the key to each new instance, whoever made it. Its first
read, call or refresh makes the key's instance, and a mount of `useNode` is a read. The key answers
the same handle while someone holds it; the runtime holds handles weakly, so a key nobody holds a
handle to and that has no instance costs nothing. A key's instance lives until it is evicted.
Whether an evict destroys depends on what waits when its close ends, so do not join events,
reports or `inspect` entries on the instance ordinal or the incarnation across an evict; join on
the node and key.

## Params change only through a refresh

A node's params change only through its refresh, or go back to its key's first params when its
instance is destroyed. A read posted while an evict's close runs keeps the instance and its params;
one posted after the close ends meets a new instance. On a node with a value, they change when a
refresh that aimed at them succeeds and was not superseded, and a refresh that fails or is
interrupted leaves them as they were. On an `Idle` node, a refresh sets them at once, since they
are what its acquire fetches with, and fetches once with them; they stay however that acquire
ends. The boxes a refresh body writes with `ctx.update` are staged: they land as its params do,
and a refresh that fails, is interrupted, or is superseded leaves every box as it was.

## Nodes reach each other through dependencies

A node reaches another node, its value or its operations, through the `dependencies` it declares,
at a key it derives from its own. Dependencies form no cycle: a cycle is refused before any of its
drivers runs, and the refusal names the path.

## Evicting a node takes its dependents

`evict` ends a node and the nodes that depend on it, and nothing else cascades on its own. Work
that spans several nodes in steps, such as sign-out, is a workflow: one at a time per runtime, with
a recovery step for when it stops partway.

## A failure stands until a retry

A failed node holds its failure: a read, a call, or a dependent's read answers it and starts
nothing. `retry` on its handle starts a new attempt, or, while the failed attempt still closes,
leaves the node `Idle` so the next read starts one. It does nothing to a node that has not failed,
so a second retry keeps the value the first one recovered. A node that failed because a dependency
failed recovers through that dependency: its retry restarts the deepest failed dependencies under
it, whose cascade returns the failed dependents to `Idle`, so the next read recovers the whole
chain. `retry` answers once it has been stepped, not when the attempt ends. An acquire that never
ends never fails, so a retry cannot reach it, unless its acquire declares a `timeout`.

## Every acquire and operation declares its timeout

Every acquire and every operation declares `timeout` in its options: a duration, or
`"unbounded"`. Nothing has a default, so a declaration that names none does not compile, and
`"Infinity"` is refused for `"unbounded"`. A refresh runs under the acquire's timeout unless it
declares its own. A body that runs past its timeout is interrupted, runs its own cleanup, and then
fails with `TimedOut`, a typed failure like any other: a read, a call, or a refresh answers it as
`Failed`, and a failed acquire stands until a retry, or until a refresh hands it other params,
which it fetches again with. The timeout counts the body's own run, from
when its dependencies are read or the lane runs it, not the wait before. A refresh of a node with
no value is that node's acquire, so the acquire's timeout bounds it. Work declared `"unbounded"`,
such as a payment sheet that waits on a person, never fails with `TimedOut` but where it bounds a
step itself with `Frond.timeout(step, duration)`, which fails the same way. A live body and a
workflow declare none: a workflow program bounds a step with `Frond.timeout`, which fails with
`TimedOut`, or itself with `Effect.timeout`.

## A stale value is served while one refresh fetches anew

A node declares how its value goes stale with `resultValidity`: `{ policy: "static" }`, the
default, never; `{ policy: "manual" }` when the app calls `invalidate` on its handle, on a
dependency's view, or on an operation's `ctx.validity`; `{ policy: "timeBound", staleAfter }` once
`staleAfter` has passed since the value landed. A node whose policy is not `static` declares a
refresh, or it does not compile. A read of a stale value answers it at once and starts one refresh
with the params it holds, never waiting for it; reads while that refresh runs start no other. A
read is `handle.read`, a dependent's acquire, a component mounting with the node from `useNode`
or `useNodes`, a second one beside a component already showing it included, a component selecting
it again after showing another key, or the first watcher arriving on a node nothing watched. `invalidate` means "refresh the next time someone looks at this
node": a value marked stale while something watches it is looked at in the next frame, so it starts
its refresh at once. A screen that stays mounted while hidden, such as one under another in a stack
navigator, is not mounted again when it shows, so going back to it is not a read: the app reads
its node when the screen gains focus, such as by running `handle.read` from the navigator's focus
callback.
Nothing runs on the clock: a time-bound value turns stale at the first read after `staleAfter`, so
a screen nobody reads again keeps what it shows. A refresh that lands, started this way or by the
app, makes the value current, and so does an operation whose body calls `ctx.validity.confirm`
because it wrote the fresh value the server answered: as the call lands, if its body succeeded and
nothing marked the value stale after it, and a time-bound value's `staleAfter` counts from then,
by the clock: `landedAt` moves a millisecond per landing within one millisecond, `staleAfter`
does not.
Operations declare no validity of their own. A stale refresh that fails starts nothing more until the value is
marked stale again or, under `timeBound`, until `staleAfter` has passed since it failed, so a
failing fetch is not retried on every render. `handle.validity.state` reads `Current` or `Stale`
with when it went stale, written in the same Sorus `Realm.update` as the value, so no watcher sees a
value that landed still marked stale. Validity ends with the incarnation: the next one starts
`Current`.

## Workflows run one at a time and belong to the runtime

`runtime.workflow(definition, input)` runs the definition's program, a plain Effect over the
handles of the runtime it is handed and the input, and answers the program's value or failure. The run belongs to the
runtime: a caller that stops waiting ends only its own wait, and the run goes on to its end. One
run is in flight per runtime: a run of a definition already in flight or queued with an equal
input joins that run, so its program runs once, and any other run, of another definition, of one
that shares its name, or of the same one with another input, queues and starts after the runs asked
for before it. The input never reaches the events.
When the program fails or dies, its `recover` is handed the cause and the input and runs before the next run
starts; what `recover` answers reaches only the events. A workflow holds no write: each step lands
as it would outside one, so `recover` is how a run puts right a step that wrote before a later one
failed. `stop` interrupts every run, queued ones included, with no `recover`, and returns once each
has ended; its callers, and a run started after `stop` began, answer `Stopped`. A run started from
inside a run of the same runtime dies with a defect that names the mistake, since it would wait on
its own caller for good. There is no timeout: a program that never ends holds every later run of
its runtime, and an author bounds it in the program: a step with `Frond.timeout`, or the whole
program with `Effect.timeout`.

## Live work lives with its incarnation

A node's live body starts once per incarnation, after its acquire lands `Ready`, and never delays
readiness. It runs in a scope of its own, which closes before the incarnation's, so an evict, its
cascade, and `stop` end it with the rest. A refresh that lands other params restarts it. Demand
inside it, such as working only while a box is observed, is the body's to express.

## Stop cleans up

In normal use, `stop` ends every node the runtime started and runs their finalizers, within each
close's time limit, so no socket, timer, or subscription is left open. A close that runs past its
limit is reported and counts as closed, and its cleanup goes on in the background, which `stop`
does not wait for. Once `stop` begins a publish does nothing, and every channel
subscription ends without `stop` waiting on its consumer. The runtime's events end last, once every
node has closed, so a reader that kept up sees each start's end; then `stop` interrupts each sink
without waiting on it, and a sink still in a `receive` loses the events it had not read. When
`stop` answers, Frond has made its own last write to the realm, so the host may dispose the realm
at once, as `Realm.scoped()` does: what still reaches a node after that, such as a call on a node
the host kept or the end of a close that ran past its limit, is answered without touching the
realm. A read, a call or a refresh begun through a handle once `stop` began answers `Stopped`
without reaching its node; a refresh's params that are not plain data die with their `TypeError`
first. An evict
cleans up the same way for one
node and its dependents. A resource kept outside a node's scope is the author's to release. What
an operation's or a refresh's body adds to its scope is released as the body ends, however it
ends, before its callers are answered, so a node that lives long holds nothing of its settled
calls; what must outlive a call belongs to the acquire or the live body. A
stopped runtime still holds the instances it made and the queues its sinks and reporters left
unread until the host drops it, so a host that replaces a runtime lets the old object go.

## Authoring is in Effect

Acquire, operations, live work, and workflows are Effects, and they run in the app's context, captured
when the runtime starts. Promise code enters through `Effect.tryPromise`; promises appear only at
the edge, in `Frond.runEffect` and the adapters.

## Errors come back as values

Runtime calls report a failure, a defect, or an interruption as a value instead of throwing: in the
error channel on the Effect face, as a `ReadError` with `Failed`, `Defect`, or `Interrupted`; and as
an `Outcome` on the promise face, where `Frond.runEffect` answers `Success`, `Failure`, `Defect`, or
`Interrupted` and never rejects. A failure keeps the type the node, the operation, or the refresh
declared, and a defect is never reported as a failure. A helper that throws on purpose, such as `Frond.Outcome.getOrThrow`, says so where it is defined. A defect no
call answers, such as a live body's or a finalizer's, is logged at the error level through the
app's loggers, annotated with the runtime's id and, when a node's work found it, the node, the
instance's ordinal and the incarnation its spans carry.

A failure or a defect of an acquire, a call or a refresh has one report, built where its work
ended and classified by the entry for its tag of a `Frond.Failure.classify` wrap it passed in
that body, else its error class's own classification, else the wrap's `default`, else as unknown
and reported; a `silent` one has none. A failure's code is its tag, `frond/failure` for one with
none, and a defect's is `frond/defect`, so a `TimedOut` is one more declared failure, classified
`retry` and reported. A call whose body interrupted
itself is answered as a defect and has a defect's report. Every reader and caller answered with that occurrence, and every
dependent that failed with `DependencyFailed` for it, which nothing in the dependent
reclassifies, finds the same report, or none when the dependency's was silenced, through
`Frond.Report.from`, which needs no runtime, as does what `useNode` throws for a failed node. A
live body's defect, a finalizer's, and a workflow program's or recover's own failure or defect has
one too; a program that ends with a call's failure answers that call's report. Each report of the
`report` class is handed to every reporter in `RuntimeOptions.reporters` once, read from its own
queue as a sink reads: the queue holds the reporter's `capacity`, a sink's default count when it
names none, and drops its oldest when full, so a reporter slower than the failures loses the
oldest, and delivery at stop is best effort. An event's `at`, a report's `at` and a handle's
`landedAt` all read the runtime's Effect `Clock` in epoch milliseconds, so the three join by time.

## Sensitive values stay redacted

A value wrapped in `Frond.Sensitive` prints redacted. Events carry no application value but the
identity text of the instance's key, which is plain data and so holds no sealed value: a secret
or personal data in that text is handed to every sink. The fields that must carry a value print
a sensitive one redacted. A node's and an operation's declared
names are code identifiers, not application values, so events may carry them. `runtime.inspect`
is the one runtime read that carries application values, the keys, values, failures, defects and
params as they are, for a tool the app runs itself.

## Open questions

The owner's call, each one. None is open now.
