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
`stop`, operations under each of the four admissions, node keys, params and refresh, and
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
to agents through eight read-only MCP tools and seven write tools that act through the app's own
handles and workflows, only on the node classes and workflows the app offered at attach, and which
records the owner's session to a file with
`--record` and serves its log again with `--replay` (`packages/hub/`); and the test harness,
`Testing.start`, `Testing.replace` and `Testing.ready` from `@frondruntime/core/testing`
(`packages/core/src/testing.ts`, `packages/core/src/testing/`), whose replacements
`Frond.Runtime.start` takes too, and `Frond.Runtime.replace`, the same function as
`Testing.replace` (`packages/core/src/replacement.ts`). A
fake declares no dependencies, so the runtime makes none of the original's, and reading or listing
them on the replaced instance throws a `TypeError`.

## One change at a time

Each node runs one acquire or operation at a time, and the next call meets it as its admission says:
`queue`, `reject`, `join`, or `latest`, and joins only a call made with the same input. Each
admission meets only calls of its own name: `reject` refuses while a call of its name is in flight,
and otherwise queues behind whatever else runs, such as a refresh.

Whoever owns the work decides when it ends. A node owns its acquires and its refreshes, so each
runs to its end whoever stops waiting. An operation's callers own its call: one that stops waiting
ends only its own wait while another shares the call, and once the last has left, a call still
waiting for the lane never runs and a running one is interrupted. The runtime owns its workflow
runs. Work that must end sooner has its `timeout`; an evict and `stop` end any of it but a
workflow run, which `stop` alone ends.

A Sorus box
in a node's result is written directly through `Realm.update`, outside that turn, by a method on
the result or by code outside the runtime, such as a UI event handler. Such a write is normal use
and has what Sorus promises, one `update` seen whole, and nothing of the lane: it is not ordered
against an operation, not staged, not taken back, in no event, and marks no validity. A write
that must be ordered against an operation is an operation.

## Reads wait for a ready value

A read answers with a value once the node is `Ready`, and reads of the same pending node share one
acquire. A reader that stops waiting, by an abort signal or a timeout around its read, ends only its
wait: the acquire goes on, so the next read shares it or finds what it left. A read whose reader
left before the request reached the node starts nothing. A `Ready` node with no readers stays
`Ready`.

## Changes appear whole

An acquire's result becomes visible in one commit, so a consumer sees the node before it or after
it, not halfway. The result is then fixed: an operation, or a method on the result, changes the node through the result's boxes,
and Sorus makes the writes of one `update` visible together the same way.

An operation body writes the result's boxes through its journal. `Frond.Journal.stage((stage) =>
section)` opens a Sorus stage and hands the section its handle; `Frond.Journal.update(stage,
recipe)` writes into it. A write names its stage and only the section holds one, so a write
outside any stage does not compile. When the section succeeds, the stage lands in one update, with
the validity word the section said, while the call still runs, and it stays landed whatever the call
does after: it records a fact, such as a server write that went through. A section that fails, dies
or is interrupted drops its stage, and its word with it. Whether a stage lands depends only on its
own section: one whose section ended lands though every caller left, the call timed out or a newer
call superseded it, as long as the body still runs on its incarnation, so a stage closed in a
finalizer, recording that the outcome is unknown, lands too. Once the incarnation ends, `stop`
answers, or the close limit gives up on the call, a stage still open is dropped and a section that
ends later lands nothing. A stage opened inside another is a Sorus savepoint: it lands into the
outer stage, which lands or drops all of it. A stage opened under one whose section has ended or that was dropped, such as from a finalizer a section registered, is refused as a reported defect, and so is a write or a validity word into a stage whose own section has ended: put cleanup around the stage, not inside it. A finalizer around the whole body, such as `Effect.onExit`, has no stage around it, so the stage it opens is a root and lands. An inner stage's word reaches its parent as the inner stage ends, so it replaces a word the parent said while the inner stage was open. A watcher that throws as an inner stage applies into a shown parent can leave the inner stage's writes in the parent without its word. A stage that cannot land, such as one with a
forked inner stage still open, is dropped, and the section ends in that defect. The body does not see staged writes outside its
recipes, and each recipe runs again as its stage lands, so it is a function of its `read`. A write
into a stage whose section has ended, from a fiber the section forked and did not join, is a
defect of that fiber, reported by the runtime. Effects that finish or interrupt their own fibers before the section returns, such as `Effect.timeout`, `Effect.race` and a concurrent `Effect.all`, may write into the stage. A fiber the section starts itself, with `Effect.fork` or its variants, is not supported inside a stage: its stage or its write after the parent's section ended can land with the parent, or vanish without a defect if the parent dropped. A write through a method on the result is not
staged: it shows at once, and stays whatever the call does after it.

A stage opened with `{ optimistic: true }` shows its writes to every read at rest from its first
`Frond.Journal.update`. A call waiting for the lane shows nothing. A failed section takes them back
as it fails; a call that ends early, by a timeout, an interruption or its incarnation ending, takes
back a stage still open with its answer, at the latest at the close limit, so none shows once `stop`
answers. Only a stage opened directly in the body takes the option; a stage inside another shows
through its parent.

Each node has its own lane. When two nodes run optimistic operations in the same realm, the
later stage can read writes that the earlier stage still shows. A guard in the later recipe can
throw on a dependency's pending value even if the dependency later rolls back. Hidden stages
and commit replays read confirmed values. In every case the recipe also sees its own stage's
earlier writes. If a recipe throws as the realm changes under shown writes, the stage stops
showing them at once and the error reaches the realm's `onError`, as the sealed defect when the body is declared with `defects: "opaque"`. A recipe that throws as its
stage lands drops the stage and reaches the call, not `onError`. Either way the call ends in that
defect, however the body ended, success, a timeout and an interruption included, and from a stage
a forked fiber holds as well; a body declared with `defects: "opaque"` answers its sealed defect
instead. A stage forked to outlive its call is dropped as the call ends, so it throws nothing after the answer. The answer does not wait for forked fibers: a stage that stops only as the runtime interrupts the fiber holding it, after the body ended, leaves the answer as the body ended it.

## A handle shows work in flight and when its value landed

A handle's `busy` is true through an acquire, from a call's or a refresh's admission to its settle,
while a call an evict ended is still releasing, whether or not anyone still waits on it, and while
a request or a retry waits through a close for the acquire after it, and false otherwise, for a
failed node at rest too. Its `landedAt`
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
and a node declared with `Key.structure` has one per key. Every field of a key names the
instance: two keys that hold the same data name the same instance, however each was spelled, and two that
differ in any field name two. A key given with a field its node's key type does not declare does
not compile, from a variable or a spread as from a literal, so a wider object cannot name a second
instance by mistake; a key typed `any` is not checked. A key that is not plain data, holds a
field that is not enumerable, nests arrays and objects deeper than 32 levels, or whose key text is
longer than 2,048 characters, is refused with a `TypeError` naming where. A later write to the object a key was given as changes nothing the
instance reads.

A node at rest `Idle` holds its key's first params and nothing else, however it came there: never
read, evicted, returned there by a dependency's cascade, or left there by an acquire that
interrupted itself. Its value, incarnation, params, validity and refresh state are gone, and the
next read, call, refresh or dependent's acquire starts a new incarnation.

An evict answers `Evicted` to what waits on the incarnation it ends. A read, call or refresh issued
while the close runs waits in the same lane: the node acquires as the close ends, with the params it
holds, and serves every request in the order it was issued, whether the app or a Sorus watcher
issued it, so the newer of two refreshes wins. A refresh that meets the node `Idle`, or while a
close runs, aimed at the params the next acquire fetches with, with no refresh waiting to aim
elsewhere, reorders nothing, so it waits on that acquire whatever waits before it, and fetches
nothing of its own. One aimed at other params sets them at once when no read, call or refresh issued
before it waits on the node, for the acquire every request issued after it waits on; behind one it
waits its turn in the lane, so each earlier request sees the params it was issued under.

A handle is an address, the node and its key. Taking one with `handle`, reading its state and
watching it start nothing. Its first read, call or refresh acquires the node, and a mount of
`useNode` is a read. The key answers the same handle while someone holds it or its node is not at
rest. The runtime holds the handle of a node at rest weakly, and forgets its key text in a later
sweep, so keys nobody holds cost memory in proportion to the handles in use. A node that is not at
rest stays so until it is evicted, and `runtime.inspect` lists those nodes alone.

An incarnation is named by a number that is unique in its runtime and rises with each acquire,
though not by one, and belongs to one key, so whatever carries the node and the incarnation is tied
to that key. Events, reports, spans and `inspect` entries join on the node and the incarnation;
events and `inspect` entries also carry the key text, on which those of one key join across an
evict.

## Params change only through a refresh

A node's params change only through its refresh, or go back to its key's first params when it comes
to rest `Idle`. On a node with a value, they change when a refresh that aimed at them succeeds and
was not superseded, and a refresh that fails or is interrupted leaves them as they were. On an
`Idle` node that no earlier read or call waits on, a refresh sets them at once, since they are what
its acquire fetches with, and fetches once with them; they stay whether that acquire lands or fails,
until the node next rests `Idle`. Aimed at the params that acquire already fetches with, it shares
it, whatever waits, unless a refresh aimed elsewhere already waits in the lane; aimed at others
behind an earlier read, call or refresh, it runs in the lane once the acquire lands, as on a node
with a value. The boxes a refresh body writes with `ctx.update` are staged: they land as its params
do, and a refresh that fails, is interrupted, or is superseded leaves every box as it was.

## Nodes reach each other through dependencies

A node reaches another node, its value or its operations, through the `dependencies` it declares,
at a key it derives from its own. Dependencies form no cycle: a cycle is refused before any of its
drivers runs, and the refusal names the path. A declaration reads only its key, and one key names
one instance, so the refusal and the instances an acquire reads come from one graph.

## Evicting a node takes its dependents

`evict` ends a node and the nodes that depend on it, and nothing else cascades on its own. Work
that spans several nodes in steps, such as sign-out, is a workflow: one at a time per runtime, with
a recovery step for when it stops partway.

## A failure stands until a retry

A failed node holds its failure: a read, a call, or a dependent's read answers it and starts
nothing. `retry` on its handle starts a new attempt, with the params the node holds. While the
failed attempt still closes, the new one starts as that close ends, and until then the node reads
`Idle` and `busy`. It does nothing to a node that has not failed, so a second retry keeps the value
the first one recovered. A node that failed because a dependency failed recovers through that
dependency: its retry restarts the deepest failed dependencies under it, whose cascade returns the
failed dependents to `Idle`, so the next read recovers the whole chain, each of those dependents
from its first params. `retry` answers once it has been stepped, not when the attempt ends. An
acquire that never ends never fails, so a retry cannot reach it, unless its acquire declares a
`timeout`.

## Every acquire and operation declares its timeout

Every acquire, every refresh and every operation declares `timeout` in its options: a duration, or
`"unbounded"`. Nothing has a default, so a declaration that names none does not compile, and
`"Infinity"` is refused for `"unbounded"`. A refresh's body runs under the refresh's own timeout: the
acquire's does not carry over. A body that runs past its timeout is interrupted, runs its own cleanup, and then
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

A node declares how its value goes stale with `resultValidity`: `{ policy: "static" }`, the default,
never; `{ policy: "manual" }` when the app calls `invalidate` on its handle, on a dependency's view,
or on an operation's `ctx.validity`; `{ policy: "timeBound", staleAfter }` once `staleAfter` has
passed since the value landed. A node whose policy is not `static` declares a refresh, or it does
not compile. A read of a stale value answers it at once and starts one refresh with the params it
holds, never waiting for it; reads while that refresh runs start no other. A read is `handle.read`,
a dependent's acquire, a component mounting with the node from `useNode` or `useNodes`, a second one
beside a component already showing it included, a component selecting it again after showing another
key, or the first watcher arriving on a node nothing watched. `invalidate` means "refresh the next
time someone looks at this node": a value marked stale while something watches it is looked at in
the next frame, so it starts its refresh at once. A refresh in flight that has not begun yet, such
as one queued behind the call whose word marked the value, is that refresh; one already running
fetched before the mark, so the next starts once it lands, and if it fails instead its failure holds
the value as any failed refresh does. A watched value never rests stale with no refresh in flight
unless a failed refresh holds it. A screen that stays mounted while hidden, such as one under
another in a stack navigator, is not mounted again when it shows, so going back to it is not a read:
the app reads its node when the screen gains focus, such as by running `handle.read` from the
navigator's focus callback. Nothing runs on the clock: a time-bound value turns stale at the first
read after `staleAfter`, so a screen nobody reads again keeps what it shows. A refresh that lands,
started this way or by the app, makes the value current, and so does an operation whose body says
`Frond.Journal.confirm` because it wrote the fresh value the server answered: as its stage lands, if
nothing marked the value stale after the word, and a time-bound value's `staleAfter` counts from
then, by the clock: `landedAt` moves a millisecond per landing within one millisecond, `staleAfter`
does not. `handle.revision` counts the same landings and each journal stage that lands, in the
update that lands it, and never goes back, an evict included; an operation body reads it as it
starts as `context.revision`, so a submit can refuse a draft made against an older value. A write
through `Realm.update` moves neither. Operations declare no validity of their own. `Frond.Journal.invalidate` and `confirm`
said inside a stage go into the innermost one, the last word winning, and land where it lands, in
the update that lands its writes: a section that fails, dies or is interrupted marks nothing, so a
caller that wants the value stale after a failed call runs `handle.validity.invalidate`. A word said
outside any stage applies at once. A refresh a landed `invalidate` starts on a watched node waits
for the lane, so it runs once the operation's body ends, and it may run before the caller's own
fiber hears the call's answer. An `invalidate` on a dependency's view is not the call's word: it
marks the dependency at once, as its handle's does, and stays if the call then fails. The
`ValidityChanged` event a landed word makes comes before its call's `CallEnded`. `ctx.validity.state` reads the value as
it stands while the body runs. A stale refresh that fails starts nothing more until the value is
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
has ended; its callers, and a run started after `stop` began, answer `Stopped`, even with an input
its definition's `input` schema refuses. Before then, such a run dies before it joins or queues, as
a call with such an input does before admission. A run started from
inside a run of the same runtime dies with a defect that names the mistake, since it would wait on
its own caller for good. There is no timeout: a program that never ends holds every later run of
its runtime, and an author bounds it in the program: a step with `Frond.timeout`, or the whole
program with `Effect.timeout`.

## Live work lives with its incarnation

A node's live body starts once per incarnation, after its acquire lands `Ready`, and never delays
readiness. It runs in a scope of its own, which closes before the incarnation's, so an evict, its
cascade, and `stop` end it with the rest. A refresh that lands other params restarts it. Demand
inside it, such as working only while a box is observed, is the body's to express.

## Channels hand a value to whoever listens now

A publish, `ctx.publish` in a body or `runtime.publish` from the host, is synchronous and answers
nothing: it hands the value to every subscription the channel has at that moment, in the order
the values were published, and a value published before a subscription attached never reaches it.
A publish is never staged and never taken back, so a value an operation published stays published
when its call then fails. It returns before any consumer runs: each subscription is read in a
fiber of its subscriber's own, never on the publisher's stack. Each subscription holds its own
queue of `capacity` values, 1024 unless it names another, and drops its oldest once full. A
channel is the object `Frond.Channel.define` answered, not its name. A subscription an acquire
makes ends with its incarnation, after its consumer drains what it held, and one a live body makes
ends with its run.

Tests: `packages/core/test/runtime/channel.test.ts`, "hands each published value to a subscriber,
in the order it was published", "drops a value published with no subscriber, which a later
subscription never sees", "keeps a value an operation published though its call then fails",
"returns from a publish before any consumer runs, so none runs on the publisher's stack", "drops
its oldest value once a subscription holds its capacity", "is told apart by the object `define`
answered, not by its name", "ends an acquire's subscription when the node is evicted: its consumer
drains and completes", "subscribes again in each run of a live body, and ends the run before".

## Stop cleans up

In normal use, `stop` ends every node the runtime started and runs their finalizers, within each
close's time limit, so no socket, timer, or subscription is left open. A close that runs past its
limit is reported and counts as closed, and its cleanup goes on in the background, which `stop`
does not wait for. Once `stop` begins a publish does nothing, and every channel
subscription ends without `stop` waiting on its consumer (`channel.test.ts`, "ends every
subscription on stop, and turns a later publish into a no-op"). The runtime's events end last, once
every node has closed, so a reader that kept up sees each start's end; then `stop` interrupts each sink
without waiting on it, and a sink still in a `receive` loses the events it had not read. When
`stop` answers, Frond has made its own last write to the realm, so the host may dispose the realm
at once, as `Realm.scoped()` does: what still reaches a node after that, such as a call on a node
the host kept or the end of a close that ran past its limit, is answered without touching the
realm. A read, a call or a refresh begun through a handle once `stop` began answers `Stopped`
without reaching its node, a call whose input its schema refuses included; a refresh's params
that are not plain data die with their `TypeError` first. An evict
cleans up the same way for one
node and its dependents. A resource kept outside a node's scope is the author's to release. What
an operation's or a refresh's body adds to its scope is released as the body ends, however it
ends, before its callers are answered, an evict or a stop that ends it included, so a node that
lives long holds nothing of its settled calls; what must outlive a call belongs to the acquire or
the live body. The one exception is a body whose release runs past its node's close limit: its
callers are answered when the close gives up, and the release goes on in the background. A
stopped runtime still holds the queues its sinks and reporters left
unread until the host drops it, so a host that replaces a runtime lets the old object go.

## The React adapter shows a node as the runtime holds it

A tree reads its nodes from the runtime of the nearest `FrondProvider`, which neither starts nor
stops it. A host that hands the provider a new runtime and then stops the old one has the tree
acquire again from the new one.
Tests: `packages/react/test/hotReload.test.tsx`, "the host stops its runtime and hands the provider
a new one; the tree acquires again from it"; conformance K29.

`useNode` suspends while its node acquires, starting the acquire of an `Idle` node, and renders the
value once it is `Ready`. Any number of components, StrictMode's double render, and a key written
inline share one acquire. A render React discards fires no effect, and a read it started is the
node's one kept read, which runs to its answer for the next render to share, so it starts no second
acquire; a hidden `Activity` pre-render starts the read, so the node is `Ready` when shown. A key
changed in a transition, or through `useDeferredValue`, keeps the value shown until the instance it
now names is ready.
Tests: `useNode.test.tsx`, "suspends while the node acquires, then renders its value, on one
acquire", "two components and StrictMode's double render share one acquire", "a key written
inline in StrictMode's double render names one instance, on one acquire", "the params that
acquired an Idle node from a component gone before it committed refresh once another refresh moved
them"; `concurrentFeatures.test.tsx`, "a hidden Activity pre-renders the read, so the node is Ready when
shown", "a key changed in a transition keeps the value shown, pending, until the new one is
ready", "a deferred key keeps the value shown while the new key acquires"; conformance K12.

Every component reading a node shows the same value in one commit, and a node's value, `busy` and
`landedAt` read by one component agree. An evict while mounted suspends again and renders the next
incarnation's value. An unmount evicts nothing and leaves nothing observing the node, so a remount
renders the same incarnation with no new acquire.
Tests: `useNode.test.tsx`, "an evict while mounted suspends again and renders the next
incarnation's value", "an unmount evicts nothing: a remount renders the same incarnation, on one
acquire"; `busy.test.tsx`; conformance K15, K17 and K22.

A `Failed` node is thrown to the nearest error boundary as its failure, and a `Defect` node as a
`Defect`, never as a failure. From the one value thrown, `handleOf` answers the node's handle and
`Frond.Report.from` its report, and a fallback that runs that handle's `retry` and resets the
boundary renders the value. A stop reaches a suspended component's boundary once, as `Stopped`,
for which `handleOf` answers no handle. A refresh's failure is not thrown: the value stays shown
and `refreshState` holds the failure.
Tests: `useNode.test.tsx`, "a node whose acquire died reaches the boundary as a Defect, not as a
Failure", "a stop while suspended reaches the boundary once, without reading again", "a refresh
that fails keeps the value, throws nothing, and its failure is the refresh state";
`handleOf.test.tsx`, "a fallback retries the Failed node its child threw, and the tree renders the
value", "the one error a hook throws answers both handleOf and Frond.Report.from", "answers no
handle for what a hook did not throw for a failed node".

Params a component passes refresh the node once per change of their params text, without
suspending, and params equal by value to the node's refresh nothing, so params written inline need
no memo. On an `Idle` node the first acquire uses them. Params that are not plain data reach the
boundary as their `TypeError`.
Tests: `useNode.test.tsx`, "params that change after mount refresh once, without suspending",
"params equal by value to the node's refresh nothing, on mount or on a render", "on an Idle node
acquires once with the params, and a sibling reads them", "params that are not plain data reach
the boundary as their TypeError".

`useNodeRead` answers the node's state without suspending: a `Failed` or a `Defect` node is a state,
and no boundary catches it. It throws only what no state says: a read answered `Stopped`, and a read
or a refresh that died, such as one whose params are not plain data, as its `TypeError`. Under a
hidden `Activity` it starts no acquire, and acquires once shown.
Tests: `useNodeRead.test.tsx`, "answers Idle, then Pending, then Ready, on one acquire, without
suspending", "a Failed and a Defect node are answered as their states, and no boundary catches
them", "a stop while the node acquires reaches the boundary as Stopped, once", "in a hidden Activity
starts no acquire, and acquires once shown", "params that are not plain data reach the boundary as
their TypeError".

`useNodes` starts every entry's acquire in one render before it waits on any, and renders once all
are ready; a list answers its values in its order. A failed entry reaches the boundary while
another still acquires, and when several failed, the first in the map does. `Preload` reads its
layers in turn, the nodes of one layer side by side, and a failed layer reaches the boundary with
no later layer acquiring.
Tests: `useNodes.test.tsx`, "starts every entry's acquire before any answers, and renders once all
are ready", "starts every entry's acquire in one render, and answers the values in the list's
order", "a Failed entry reaches the boundary while another entry still acquires", "when several
entries failed, the first in the map reaches the boundary"; `preload.test.tsx`, "reads its layers
in turn, then renders its children", "a layer may be a list of entries, whose nodes acquire side by
side", "a failed layer reaches the boundary, and the layers after it never acquire".

`useHandle` answers the runtime's handle, the same on every render with an equal key; it starts no
acquire and renders nothing again when the node changes. `usePublish` answers the same function on
every render, which publishes on the provider runtime's channel.
Tests: `useHandle.test.tsx`, "names the runtime's handle on every render, starts no acquire, and
renders nothing again when the node changes"; `usePublish.test.tsx`, "answers the same function on
every render, which publishes on the runtime's channel".

## Authoring is in Effect

Acquire, operations, live work, and workflows are Effects, and they run in the app's context, captured
when the runtime starts. Promise code enters through `Effect.tryPromise`; promises appear only at
the edge, in `Frond.runEffect` and the adapters.

## Errors come back as values

Runtime calls report a failure, a defect, or an interruption as a value instead of throwing: in the
error channel on the Effect face, as a `ReadError` with `Failed`, `Defect`, or `Interrupted`; and as
an `Outcome` on the promise face, where `Frond.runEffect` answers `Success`, `Failure`, `Defect`, or
`Interrupted` and never rejects. A failure keeps the type the node, the operation, or the refresh
declared, and a defect is never reported as a failure. A helper that throws on purpose, such as
`Frond.Outcome.getOrThrow`, says so where it is defined. A defect no call answers, such as a live
body's or a finalizer's, is logged at the error level through the app's loggers, annotated with the
runtime's id and, when a node's work found it, the node and the incarnation its spans carry. So is
the defect of an operation's body whose callers all left, and a finalizer that dies after its body
failed, whose callers are answered with the body's failure. That finalizer's defect is logged and
has no report of its own: a call has one report, for what its callers are answered with.

A failure or a defect of an acquire, a call or a refresh has one report, built where its work
ended and classified by the entry for its tag of a `Frond.Failure.classify` wrap it passed in
that body (a wrap inside an `Effect.retry`, or inside a `catch` that fails again, does not reach
the failure that follows, so a wrap goes outside both), else its error class's own classification, else the wrap's `default`, else as unknown
and reported; a `silent` one has none. A failure's code is its tag, `frond/failure` for one with
none, and a defect's is `frond/defect`, so a `TimedOut` is one more declared failure, classified
`retry` and reported. A call whose body interrupted
itself is answered as a defect and has a defect's report. Every reader and caller answered with that occurrence, and every
dependent that failed with `DependencyFailed` for it, which nothing in the dependent
reclassifies, finds the same report, or none when the dependency's was silenced, through
`Frond.Report.from`, which needs no runtime, as does what `useNode` throws for a failed node. A
live body's defect, a finalizer's that no call answers, and a workflow program's or recover's own failure or defect has
one too; a program that ends with a call's failure answers that call's report. A program that
interrupted itself is answered as a defect and has a defect's report; a recover that did has one
too, though its callers are answered with the program's exit. A body or a program
that dies with a call's failure, as `Effect.orDie` makes, answers that call's report when it is
`report`-class, and has a `frond/defect` report of its own when it was `silent` or `expected`, so a
crash is never missing from the tracker. Each report of the
`report` class is handed to every reporter in `RuntimeOptions.reporters` once, read from its own
queue as a sink reads: the queue holds the reporter's `capacity`, a sink's default count when it
names none, and drops its oldest when full, so a reporter slower than the failures loses the
oldest, and delivery at stop is best effort. An event's `at`, a report's `at` and a handle's
`landedAt` all read the runtime's Effect `Clock` in epoch milliseconds, so the three join by time.

## Sensitive values stay redacted

A value wrapped in `Frond.Sensitive` prints redacted. Events carry no application value but the
key text of the instance's key, which is plain data and so holds no sealed value: a key that
holds one does not compile, and one passed past the types is refused with a `TypeError`, and a
secret or personal data in that text is handed to every sink. The fields that must carry a value
print a sensitive one redacted: a report's message, and a listed field built from a sealed value,
hold `<redacted>`, a listed field that holds the sealed value itself is dropped, and `toError` and
`tags` carry no more of it than the report. A node's and an operation's declared names are code
identifiers, not application values, so events may carry them. `runtime.inspect` is the one runtime
read that carries application values, the keys, values, failures, defects and params as they are,
for a tool the app runs itself.
Tests: `packages/core/test/runtime/sensitive.test.ts`, "reaches no event, and a report and its
exports only as <redacted>", "is refused as a key, so an event's key text never holds one".

## Open questions

The owner's call, each one. None is open now.
