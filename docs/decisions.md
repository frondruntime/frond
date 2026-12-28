# Frond 1.0 rulings

The owner's rulings in effect, by area, and nothing else. Each bullet states what holds now and the
reason, in one sentence, when the reason is not obvious. A ruling that changes another is an edit
of that bullet, rewritten to what holds now. A bullet whose rule no longer holds is deleted.

Source code does not cite rulings by number: a comment states the reason in place, so it reads
without this page.

The starting points are in `AGENTS.md`, and what an app can count on is in `docs/guarantees.md`.

## Guarantees

- The guarantees describe the golden path: what holds in normal use. Normal use is decided by the
  shape of the author's code, never by timing. Code is normal-shaped when it (1) reaches Frond only
  through what it was handed: the host through the runtime and handles, a body through its
  context; (2) keeps every resource in a node's scope; (3) compiles with no cast and reaches no
  internal; (4) does not stop the runtime that runs a body from inside that body, or call the
  runtime from work the runtime is ending. Any interleaving, interruption or failure of
  normal-shaped code is normal use. A read, call, refresh or evict issued from a Sorus watcher,
  such as one of a handle's `state`, is normal-shaped: watching state and acting on it is what
  an app does with it. A finding is classified by its smallest repro, independently of repair cost, and the first
  match decides:
  1. **Author's.** Frond did what it documents and the app is wrong through the author's own
     logic, such as publishing a success before the backend confirmed it. Ignored: no code, no
     doc, no test.
  2. **Edge.** The repro is not normal-shaped; this is read, not run. A rare execution order is
     not an edge merely because it is rare. Closed only by construction, otherwise parked.
  3. **Unproven.** Nothing that ran shows the behavior: no failing repro, no existing test that
     asserts it. Dropped, and never reported as a confirmed bug.
  4. **Bug.** A sentence of `docs/guarantees.md`, a ruling, or the slice's plan as the owner
     approved it is false for the repro; each stays an obligation until the owner changes it.
     Fixed, with the repro as its test. An expensive bug remains a bug; a cheap patch does not
     establish a new guarantee.
  5. **Silence.** None of those speaks. The builder takes the most conservative default and
     lists it.

  Closed by construction means one of three things, each adding no state: a type or API shape
  that stops the code compiling or leaves it nothing to call; a state machine with the bad state
  removed; a throw at a check that already exists, naming the right call. A fix that adds a state,
  a flag, a fence, a timer or a branch is machinery, allowed only for a bug that no deleting or
  unifying fix closes. A parked edge gets at most one sentence where its reader looks
  (`docs/guarantees.md`, `docs/vocabulary.md`, a doc comment), no code, no test, and one line in
  the hand-back. Only the owner promotes an edge to a bug or approves machinery for one. Numbered
  guarantees read as literal absolutes turned edges into repeated fixes that a normal app did not
  need.

## Kernel

- The kernel ported from the earlier 1.0 build stays, and the seeded model test proves it: each
  kernel case gets a model operation, and a bug the model finds is fixed in the kernel. Where the
  interpreter has to fill in something the step does not say, the step is changed to say it. A
  state that no step and no runtime decision reads is removed rather than carried: a dispose
  during a close goes straight to `Disposed`, and the runtime waits for the close still in flight.
- The call queue's insert rules are held by `admit` and by the seeded answers test, which checks
  them after every step, not by inbox types: tuple types for the reject rules lose their shape at
  every `map` and `filter`, and the helpers that keep it cost more kernel code than the rules hold.
- The kernel's step stays plain data and imports no Sorus. Sorus is the one layer anything outside
  the kernel watches: the interpreter writes every box a consumer or devtools subscribes to, the
  graph's shape included, in the job's one Sorus update, so apps, React and devtools subscribe
  the same way. State in Sorus boxes inside the kernel would fire watchers mid-step and turn the
  seeded runs into runs through a realm.
- The kernel carries no live state, holds, or live writes, and a result is fixed once acquired: a
  call's settle answers its callers and keeps the value, and change lives in the result's own
  boxes. Live work runs outside the kernel, started by the runtime. Removed with them are the
  cell's `version`, which no step read, and the commit's source.
- A call's callers are answered only from its own end. A running call whose incarnation an evict
  or a dispose ends is releasing, whether callers remain or every one left: `Closing` or `Disposed` holds its job, its callers, and the
  reason it was ended for, and its own `Settled`, posted once its fiber has exited and its
  finalizers ran, answers them with that reason, whatever its exit. A call `latest` superseded
  first answers `Superseded`. A caller that leaves meanwhile hears nothing. When the close
  gives up at its limit before the call ends, its `Closed` answers them, since a caller must not
  outlive `stop`. Why: the close used to answer them in its own step while their body was still
  being interrupted, so a caller could resume before what its body held was released.
- Whoever owns work decides when it ends, and the kernel holds the ownership. A node owns its
  acquires and refreshes, so they run to their end and a reader's leave never reaches the kernel;
  an operation's callers own its call, so the last one to leave drops it from the lane or interrupts
  it; the runtime owns a workflow run. A leave counts until the call's settle runs. Why: while a
  reader could cancel an acquire or a refresh, the kernel, the runtime and the registry each kept a
  count of who still waited, and each disagreement between them was a bug. A read that gives up
  now leaves the load running, and its entry in the cell until the load ends.
- Releasing ends at one of those two points, and the step names it with a `Released` order: the
  interpreter drops the call's stage and records its end there, and `busy` holds until then. A
  `Settled` that arrives after the close gave up does nothing. Why: the drop used to wait on that
  late `Settled`, so an optimistic call's guess was taken back after `stop` had answered, and a call
  every caller had left released unseen by `busy`.
- Whether a settle lands what its body did is the step's predicate `lands`, read by the
  interpreter, and a call carries its kind, operation or refresh, from when it is made, so the
  landing reads its kind rather than its name; admission still meets a refresh by its name.

## Sorus boxes

- Frond owns Sorus. A Sorus limit Frond meets is fixed in Sorus or proposed there, rather than
  worked around in Frond.
- Frond installs the published Sorus and sorus-react at an exact version instead of linking a
  checkout: a linked package resolves React from its own checkout, and two copies of React break
  every hook.
- Core imports Sorus through `@frondruntime/sorus-effect`, which re-exports all of Sorus and adds
  its Effect helpers, such as `Program.whileObserved`, for live bodies to use; the React adapter stays on
  Sorus.

- A Sorus box in a node's result is made by that incarnation's acquire and belongs to that
  incarnation alone. Frond fences its own writes by incarnation, and a write to a box of an ended
  incarnation reaches only that box, unreported: Sorus keeps identity out of its writes, and new
  boxes per incarnation keep a stale write out of the current result without a Sorus patch.
- Code outside the runtime, such as a UI event handler, may write a box in a node's result with
  `Realm.update`, directly or through a method on the result, and that is normal use: 0.x apps
  write a result from a handler, and whoever holds the result and the realm can write, so a ban
  would need read-only views of every result. The write has Sorus's promises and none of the
  lane's: not ordered against an operation, not staged, not taken back, in no event, marking no
  validity. A running operation that writes the same box replays its recipe over the handler's
  value as its stage lands, and which of them wins is the author's logic. A method on the result
  is the advised shape, so the node keeps its own rules in one place.
- A box or computed value in a node's result is named with a leading `$` (`$messages`,
  `$replies`), in samples, docs, skills, and the playground. Why: Sorus's own rule marks every
  observable with `$`, and an agent reading both libraries' skills meets one convention.
- One job steps and writes the state box in one Sorus `Realm.update`, and a box write in a node's
  result is kept out of it: the only author code inside that update is a call stage's replay,
  which undoes only its own writes when it throws, so a throwing box write leaves the commit
  standing.

## Scheduler

- Each posted job is one task of the caller's Effect dispatcher, scheduled from the poster's
  stack to run in a later task; the scheduler keeps no queue and no pump of its own. The dispatcher's
  FIFO is the only order, so a job that posts jobs, or a reader that reads in a loop without
  yielding, lands behind whatever already waits, such as another instance's close, and a test clock
  tracks every job a wake posts. It has no lifetime of its own, so a job posted during shutdown
  still runs; whatever owns the instances owns their shutdown.
- A job only updates state and returns its outputs: caller code such as a reader's resume, which
  runs in the job's task right after the job returns, off the job's stack.
  The one caller code a job runs is the Sorus watchers of its state box write, its last act, once
  its bookkeeping is done. A defect in a job or an output is reported in a task of its own,
  since a throw into the Effect dispatcher would drop the rest of its batch. `Runtime.start` logs
  each reported defect, such as a live body's or a finalizer's, with `Effect.logError` in the
  context it captured, never throwing it at the host: the app's loggers see it, and an uncaught
  throw would end a Bun or Node process.
- An answer is delivered by its job: a `Read` reads the cell there, and the reader resumes in the
  same task, before any job posted meanwhile, such as an eviction a watcher posts.
- There is no runtime-wide idle: each wait names its own target. A job's `done` runs after that
  job's outputs, even when it threw; a close waits for nothing runtime-wide; a dependency close will
  wait on each dependent's own close, captured when the cascade is stepped. A runtime-wide wait is
  starved by any fiber that keeps posting.
- The runtime keeps Effect's default scheduler in the browser, and Frond ships no option to change
  it: its `setTimeout(0)` wake costs about 4 ms per hop only on long nested chains, and React's
  300 ms fallback throttle, not the hop, is the delay an app sees. A hybrid wake is the candidate
  if this changes; `docs/research/browser-scheduler.md` holds the measurements and what adopting it
  would take.
- An instance forks its work in the context the runtime captured when it started, so a body, its
  timeout and its cleanup run on that caller's scheduler, as its jobs do. A context made for each
  instance gave it a scheduler of its own, woken by microtasks: a body that yields as it works kept
  the host from its turns, so its own timeout fired late. Only a fork's first step, the one that
  leaves the job's stack, is a microtask, so starting work waits for no turn of the host. A close
  that runs several finalizers takes more host turns than it did.
- The kernel's step and the interpreter are plain synchronous code; Effect runs author code and is
  the face every runtime operation is written once on. A caller waits through `Effect.callback`,
  whose cleanup is installed in the step that posts the intent, so no interruption mask is needed.

## Runtime

- `stop` interrupts each node's forked acquire and call body as it posts its dispose, and a
  `Close` interrupts them on the job's stack, instead of fencing them on a stopped flag; only a
  body that has not started is interrupted synchronously, so author cleanup runs in the close
  fiber.
- A call's body runs in a fiber of its own and never outlives its incarnation: the close
  interrupts and awaits the body before it closes the incarnation's scope. A body is interrupted when an
  evict or `stop` ends its incarnation, when a `latest` call supersedes it, and, for an operation,
  when its last caller stops waiting. A `stop` awaited from inside the shutdown is outside normal use.
- A running call has one record, which holds its fiber and its open journal stages, and ends in
  one place, whether its body settled or its close gave up on it.
- A call is placed when its job runs. A caller that left before then starts nothing, unless its
  call would only join the one already running, of its name and input: that call hears the late
  caller arrive and leave. Why: dropped there, a caller who arrived and left while another took over
  left the call with nobody, and its body was interrupted under a caller still waiting. Anywhere
  else, a late caller's call would queue, be refused, or supersede, each of which starts something.
  Every operation caller's leave reaches the kernel: the runtime posts the late call marked as
  left, then its `Abort`, and the kernel alone decides whether it joins (R57); an `Abort` for a
  caller it does not know does nothing (R47).
- A settle hears first the leave of every caller that left the call it ends or a call queued behind
  it: the runtime steps their `Abort` before the settle, and the kernel drops a queued call no
  caller is left on (R49) before the settle could start it. Why: a caller's resume is gone the
  moment it leaves, while its `Abort` is a job behind it, so a settle in between started a queued
  body for nobody, behind an operation, an acquire or a refresh alike.
- An operation's or a refresh's body runs in a scope of its call's own, which closes as the body
  ends, before its callers are answered: a resource or a fiber the body adds to its scope ends
  with the call, and a finalizer that dies there after the body succeeded ends the call as a defect.
  After a body that failed, the callers are answered with the body's failure, which is what they can
  act on, and the finalizer's error is logged. A defect no caller is left to hear is logged too. The call's timeout bounds the body, not its finalizers. Why: in the
  incarnation's scope each call left its finalizers behind until the evict, so a node that lives
  as long as the session grew with every call and every refresh. What must outlive a call belongs
  to the acquire or the live body; an operation that has to start it adds it to a scope the
  acquire kept in the result.
- A failed node is restarted by its handle's `retry`, or by a refresh handed params other than
  those it failed with, which fetches with them as a retry would; never by a read, a call, or a
  refresh with the same params or none, which answers its failure. A retry of a
  node that failed with `DependencyFailed` restarts, in one job, each failed node under it, through
  its declared dependencies, that has no failed dependency of its own; their cascade returns the
  failed dependents to `Idle`. A retry that meets the failed attempt's close waits in the closing
  node as a reader does, so the new attempt starts as the close ends. A retry of the named node alone would meet its dependency's standing
  failure again, which leaves a dependent's retry dead.
- An instance at rest with a value, with its handle held, costs about 5.1 KB on Bun, and a handle
  alone about 1.4 KB; this is accepted for 1.0. Every box, table and Effect beyond the state record
  is made on first use, and each part's functions are written once. Hermes is not measured yet.
- A body on a node's lane (its acquire, a refresh, or an operation) that awaits a call or a
  refresh of that same node dies at once with a defect naming both, through `self` or a handle,
  whatever the admission, and so does work it forked. The lane runs one job at a time, so the
  awaited job would start only once the body ended, and the call hung until its timeout. The live
  body runs beside the lane and may call its own node. A cycle through other nodes is not
  refused.

## Operations

- An operation is the one change concept: an Effect body that runs in the node's lane under the
  admission it names. A change with no I/O is a method on the result that writes its boxes with
  `Realm.update`; agents routed every change through actions, so a change that needs no lane has
  no lane to reach for.
- A node instance counts its landings in `handle.revision`: the acquire that commits a value, each
  refresh that lands, and each journal stage that lands, never reset by an evict. An operation body
  holds the count as it starts in `context.revision`, so an app refuses work made against an older
  value without comparing values; a direct `Realm.update` does not move it, since the app made
  that write itself.
- A node is declared in two parts, `Frond.Node(declaration, behavior)`. The declaration is types
  and data: `name`, `key`, `result: Frond.Result.type<R>()`, `dependencies`, `params`,
  `resultValidity`, `meta`. The behavior is the Effect bodies: `acquire`, `operations`, `refresh`,
  `live`. TypeScript fixes every type the declaration names before it types the behavior, so each
  body's `ctx` is typed with no generic or annotation; the two in one object leave the bodies
  untyped, and a result inferred from the acquire cannot reach the operations beside it.
- A node declares `operations: { name: Frond.Operation(body, { admission, timeout }) }`.
  The body comes first and the options second, and `admission` and `timeout` are required.
- An acquire and a refresh are declared as an operation is, the body first and its options after:
  `acquire: Frond.Acquire(body, { timeout })` and
  `refresh: Frond.Refresh(body, { timeout })`, so one shape serves every body. A live
  body takes no options: `live: Frond.Live(body)`.
- A body declared outside its node's behavior has no node to type its `ctx`: its result reads as
  `DeclaredOutsideItsNode`, so reading it, or attaching the body without typing its `ctx`, is
  refused by name.
- Every acquire, refresh and operation declares its own timeout in its options, a duration or
  `"unbounded"`, with no default and no inheritance, since an optional bound is never set, a
  default fails user-driven work, such as a payment sheet, early, and a refresh can need a bound
  its acquire does not. `"Infinity"` is refused for `"unbounded"`, which reads as a decision in
  review. A live body and a workflow take none. `Frond.timeout(step, duration)` bounds one step inside unbounded work with the same
  `TimedOut`, which carries the declared duration and keeps its own tag apart from Effect's
  `TimeoutError`. The field is a function
  so that each body's `ctx.result` takes its type from the acquire beside it.
- Every close has a time limit: `Frond.Runtime.start` requires `closeTimeout`, a duration or
  `"unbounded"`, and an acquire's options may declare their own in its place. Why: a slow or
  never-ending finalizer otherwise hung reads, dependents, and `stop` with nothing reported. Past
  the limit the close is reported as a defect with `TimedOut` and counts as closed; its cleanup goes
  on in the background, which `stop` does not wait for. `Testing.start` defaults it to
  `"unbounded"`.
- A body takes one input. Plain data is taken in its canonical form when the operation is called
  and the body runs with its frozen copy, so a later write to the caller's object reaches no body.
  Its text and its copy come from one read of each field, so a getter cannot make them disagree;
  the same holds for a key and params. Any other input, such as a `Blob`, a `File` or a callback,
  is allowed and is the caller's own value, at its handle or in a dependent's view: the body runs
  with it as it is, and a `join` or `latest` call matches it by identity, so only a call with the
  same object joins it; a primitive that is not plain data, such as `5n` or `NaN`, matches by its
  value. An object holding such a value anywhere inside it is opaque as a whole, so none of it is
  copied; an array with a field beyond its elements, such as a regex match, is such a value. Why: an upload or a callback is ordinary operation input, and a copy of it is no copy at
  all. Devtools
  never carries an input today; one that does shows an opaque input as a placeholder. An input
  whose type may be `undefined` may be left out at the call; any other input is required.
- Params a refresh is handed that are not plain data, and any params handed to the refresh of a
  node that declares none, at its handle or in a dependent's view, make the call die with a
  `TypeError` whatever state the node or the runtime is in: the caller's bug wins over `Stopped`,
  `Evicted`, or a failed node.
- `reject` is per name: it refuses a call while a call of its own name waits or runs for a caller,
  and queues behind a call of another name. A running call every caller left is ending, as for
  `join` and `latest`, so a new call queues behind its cleanup rather than being refused. Why: a lane-wide refusal failed a user's Save during a background
  refresh the runtime started itself; one operation that must block another shares a name.
- A call joins only one made with the same input, by its canonical text. Under `join` a call made
  with another input queues behind and runs with its own. Under `latest` a call made with the input
  of the newest call in flight joins it instead of restarting it, so a `latest` operation that takes
  no input behaves as `join`. A running call every caller left is not in flight: a `latest` call
  made with its input supersedes it, so its late result is ignored, and runs anew. A refresh is
  always in flight until it ends, so one aimed at the same params joins it.
- Admission reads the lane's inbox for each call it places, so a call costs time in the calls
  already queued on its node. An indexed inbox is deferred: it adds kernel state, and only a node
  with many calls queued at once would feel it.
- An operation body writes the result's boxes through its journal, not its context:
  `Frond.Journal.stage((stage) => section, { optimistic? })` opens a plain Sorus stage and hands the
  section its handle, and `Frond.Journal.update(stage, (read, write) => ...)` writes into it, in
  Sorus's own `update(stage, recipe)` shape. Why: a write names its stage, so a write outside any
  stage fails to compile on its own line ("Cannot find name 'stage'"), and the body, not the
  runtime, says which writes record one fact. The context's `update` and the `optimistic` option
  were removed from operations; acquire, refresh and live keep `ctx.update`.
- A stage lands, in one job and update with the word said in it, as its section succeeds, and stays
  landed whatever the call does after, since it records a fact such as a server write that went
  through; a section that fails, dies or is interrupted drops its stage as it ends. A stage whose
  section ended lands though every caller left, the call timed out, or a newer `latest` call
  superseded it, as long as the body still runs on its incarnation: a finalizer's stage, recording
  that the outcome is unknown, lands too. Once the incarnation ends, `stop` answers, or the close
  limit gives up on the call, an open stage is dropped and nothing more lands. Why: whether a
  write happened is a fact of the section, not of who still waits for the answer. This replaces
  the ruling that a call's whole stage landed or dropped at its settle.
- A stage opened inside another is a Sorus savepoint and takes no `optimistic` option; it lands
  into its parent and hands its word up. A recipe runs again as its stage lands, so it is a
  function of its `read`; one that throws ends the section in that defect with nothing landed. A
  write or word into a stage whose section has ended, from a fiber the section forked and did not
  join, is a defect of that fiber and is reported. There is no `Journal.land` shorthand and no
  exported `Block`: a single write is `Journal.stage((stage) => Journal.update(stage, recipe))`.
- `{ optimistic: true }` opens the stage visible, an optimistic change: its writes show to every
  read at rest from the first `Journal.update`. A failed section takes them back as it fails; a call
  that ends early takes back a stage still open with its answer, at the latest at the close limit,
  before `stop` answers. A stopped optimistic stage, whose recipe threw as it replayed over a newer
  value, is the section's answer, a defect. Visible stages compose in the order they open in the
  realm, so a dependent can show a change based on a dependency's pending write; keep a stage
  hidden if its recipe must check confirmed values. A hidden stage, a refresh, a `Realm.update` and
  a stage replayed at commit read confirmed values with their own earlier writes. Defaults kept
  until a use asks otherwise: a call waiting for the lane shows nothing until its body runs; a
  computed or a watcher reads a guess at rest and follows it back as it drops; no event tells a
  guess shown or dropped; a refresh takes no `optimistic` option.
- A method on the result stays a plain `Realm.update` and is not staged, since staging it would
  need an ambient stage in Sorus.
- When a recipe throws as the realm changes under a visible stage, or as any stage lands, the call
  answers with that defect and its one matching report, however the body ended: success, failure,
  a timeout or an interruption, and from a stage a finalizer opened or a forked fiber holds. One
  function ends every root stage, landed or dropped, and keeps the throw on the call's record; the
  answer reads it, or a stopped stage still open, after the call's scope closes and before an
  opaque body's defects are replaced, so the throw is sealed like any other defect. A replay throw reaches the realm's `onError` too, since Sorus reports it, so an opaque body's recipe is wrapped to throw its sealed defect on a replay before Sorus sees it, while its first run, the write itself, throws to the body, which may catch it; a landing throw reaches only
  the call, since Sorus rethrows it to the code landing the stage.
- A stage opens at the root of the call or under a stage still open. One under a stage that has ended, landed or dropped, such as from a finalizer its section registered, is refused, and so is a write or a validity word into such a stage: a reported defect whose message says to put cleanup around the stage, not inside it. A finalizer around the whole body has no stage around it, so its stage is a root. Why: the walk up to the nearest open stage landed a write whose own parent had dropped. An inner stage's word reaches its parent as the inner stage ends, not as it is said. A stage that cannot
  land or apply, such as one with a forked inner stage still open, is dropped and its section ends
  in that defect, so no stage outlives its section. Any throw as a stage lands or applies that
  no recipe threw, Sorus refusing it that way or a watcher's, is the section's defect only, and
  leaves the call's answer to the body; a recipe's throw, even a Sorus error from inside it, owns
  the answer. A throw is the recipe's when it is the very value the recipe last threw on a
  replay, by `Object.is`, so a thrown `NaN` counts. Why: telling them apart by the error's class handed a recipe's Sorus error to the
  section and a watcher's throw to the answer. Edge: a watcher that throws the same primitive a
  recipe just threw, such as the same string, is taken for the recipe's throw. A fiber the section starts
  itself with `Effect.fork` is not supported inside a stage; `Effect.timeout`, `Effect.race` and a
  concurrent `Effect.all` join their fibers before the section returns, so they are.
- A consumer calls `handle.operations.name(input)`, an `Effect<Output, ReadError<E>>` whose `E` is
  the operation's failure and the node's. A call on an `Idle` node acquires first, a call on a
  failed node answers the failure without running a body, and a call after `stop` began answers
  `Stopped`.
- A failure is classified by its error class, never by a body's options: an app's error extends
  `Frond.Failure.Tagged(tag)<Fields>(entry)`, or `Frond.Failure.SchemaTagged<Self>()(tag, fields,
  entry)` for one decoded by Effect Schema, whose entry, a constant or a function of the failure,
  is required, so an expected failure, such as a logged-out user's, reaches no tracker. Why: the
  class knows what a failure means, and a map typed from the body made the node class depend on
  itself once a body read the class. A class that cannot use the bases writes the
  `Frond.Failure.classification` method, which is the protocol the reports read.
- `Frond.Failure.classify(effect, entries)` around a call in a body is the local exception, for an
  error the app does not own or for one use. Its entry for a tag wins over the class's, and its
  `default` applies only below the class's: the wrap overrides, its default does not. Nested wraps
  merge per tag and the outer one wins; a failure re-tagged after a wrap loses the wrap's entry for
  its old tag and keeps its default. The label rides on the Effect cause, on failure reasons
  alone, so a defect or an interrupt inside a wrap is never classified by it, and on nothing else:
  a label belongs to one occurrence. A failure with no label and no class classification reads as
  `{ recovery: "unknown", report: "report" }`. A wrap meant to hold across a retry or a `catch` that
  fails again goes outside it, which the docs and skills say: `Effect.retry` gives up with a fresh
  cause, as does a `catch` that fails with the error it caught, so a wrap inside either loses its
  label, for an error object as for a string. Why the label is not also
  kept by the failure object: a table keyed by it reached only objects, and carried a wrap's label
  into a later body that failed with the same object and no wrap. Why not a wrapper carrying the label:
  callers, retry predicates and `catch` must see the original failure, and a primitive cannot
  carry a label without one. Why the wrap came back after its removal: removing it closed one
  composition at the cost of a breaking change, where the rule closes it at none.
- A classification does not cross nodes: the report is built where the body that met the failure
  ends, and a caller that forwards the answer finds that report, so a wrap around a call into
  another node would change nothing and does not compile. A body that takes the failure out and
  fails with it again met a new occurrence, classified where it ends.
- `TimedOut` of a body's own timeout is classified by Frond, `retry` and `report`, with no
  override per operation: a body cannot wrap its own timeout, and a hang is worth hearing of.
- A classification that throws reads as none and is logged once, since a report must never fail
  the work it reports.
- A body that interrupts itself is answered to its callers as a defect, and has a `frond/defect`
  report like any defect a caller sees, so a crash a user sees is never missing from the tracker.
  A workflow program that interrupts itself is the same. A recover that interrupts itself has a
  `frond/defect` report too, while its callers are answered with the program's exit.
- A body or a program that dies with a call's failure, as `Effect.orDie` makes, answers that
  call's report when it is `report`-class. When the call's was `silent` or `expected`, the death
  has a `frond/defect` report of its own, by the same reason.
- One occurrence has one report: a dependent that failed with `DependencyFailed` answers the
  dependency's report, even where it reads `Defect` and the dependent's state `Failed`, so a tracker
  counts and groups one incident once, under its cause.

## Keys

- Every node declares its key, and leaving it out is a type error: `key: Key.singleton()` for one
  instance per runtime, named with no key, or `key: Key.structure<{ readonly shopId: string }>()`
  for one instance per key. There is no `Key.type` and no alias for it, and no `Key.schema` yet.
  Why: a declared key reads the same in every node, as 0.x's `Key.singleton` and `Key.structure`
  did. A key is plain data, fixed for the instance it names. `runtime.handle(Orders, { shopId })`
  takes the key and nothing else, and the acquire, the operation bodies, and the refresh read it as
  `ctx.key`. What a node fetches with and can change is its params, not its key.
- `Key.structure<K>()` takes no projection: every field of a key names the instance, and its key
  text is the one text that does. Data a fetch needs that should not name an instance of its own is a param.
  Why: under a projection, which spelling of a key reached the instance first decided `ctx.key`,
  so the answer depended on timing, and the cycle check and the acquire could read two graphs.
- Where a key is given, `runtime.handle`, `Dependency.on`, the hooks and `Preload` refuse a field
  the key type does not declare, by a type alone. Why: TypeScript refuses an extra field only in
  an object literal, and every field is identity, so a row passed from a variable named a second
  instance silently. A union given as the key is checked member by member. A key typed by a type
  parameter is refused, since it may be wider: a helper takes `Frond.KeyOf<typeof Node>`. Left
  unchecked: a key typed `any`, Testing's helpers, and a conditional expression whose wider branch
  TypeScript folds into the narrower one before the key is checked.
- The cycle walk, the instances an acquire reads, and a retry's targets each evaluate the
  declarations, and agree because a declaration reads only its key and one key names one instance.
  Why: keeping the evaluated edges would hold an entry for every key a walk met but never made.
- Two keys name the same instance when they hold the same data, so the same key text: it orders the
  fields, drops a field that is `undefined`, and reads `-0` as `0`. An array element that is
  `undefined` is kept, since dropping it would move the elements after it, and reads apart from
  `null`; a hole is refused, and so is an array with a field beyond its elements, such as a regex
  match's `index` or a template's `raw`, which a copy by index would drop. The key stays the plain-data object the caller wrote; key text is
  only what compares it. `handle` walks the key once per call for its text and answers the same
  handle for the same text; only a call that finds no handle walks it again to copy it, and the
  instance keeps that frozen copy. Frond caches no key text: a caller that names a node on every
  render pays one walk per call.
- A key that is not plain data is refused where it is given: `Key.structure` does not compile for such a
  type, `handle` throws a `TypeError` that names where the key holds it, and a dependency named with
  such a key ends its dependent's acquire as a defect. The type check, which a node's params and an
  operation's input share, also refuses `any`, `object` and `{}`, which may hold a `Date` or a
  function, and a type parameter such as `T extends { id: string }`, whose fields stay unknown
  where it is checked.
- A key has one record for the runtime's whole life: its handle, its cell, its lane and its boxes.
  A node that comes to rest `Idle`, however it got there, forgets its incarnation, params, validity
  and refresh state, and starts again from its key's first params, as 0.x deletes an evicted node's
  cell. Why: with a second instance object per key, whether a request met the old one or a new one
  turned on when it was issued against the close, and requests crossed between the two out of order.
  The cost: params do not outlive a rest, so a dependent that a failed dependency's retry returns to
  `Idle` acquires with its first params unless its reader hands it others.
- A read, a call or a refresh that meets a closing node waits in that node's lane and is served in
  the order issued, at the next incarnation, with the params the node holds; pinned work answers
  `Evicted`.
- A handle is an address, node and key: `handle` starts nothing, and the key answers the same handle
  while someone holds it or its node is not at rest. The runtime holds a node at rest weakly and any
  other strongly, and sweeps the key text of collected ones as entries double. Why: a list that takes
  a handle per row must cost nothing that outlives the row. Eviction stays explicit for 1.0, and the app owns it: the code that knows the navigation, a
  screen or a route, evicts what it showed, and the runtime and the React adapter never evict by
  themselves, on unmount or on a timer. Why: 0.x keeps a node until it is evicted, so an eviction
  on unmount would lose a migrating app the state it left in a node, and a retention option per
  node can be added later without breaking an app, where a default eviction could not be taken
  back. What reopens this is an app whose keyed instances grow without bound with no code placed
  to evict them, such as a node per feed row, more than a number measured on Hermes.

## Node classes

- A node class is constructed by its runtime once per incarnation, after the acquire answers and
  before `Ready`; a refresh keeps the instance and an evict ends it. Its base extends Sorus's
  `Model.Class` and gives `this.name`, `key`, `params`, `result`, `operations`, `realm`, a
  protected `dependencies`, and a protected, synchronous `addFinalizer` run as the incarnation's
  scope closes. A
  constructor that throws fails the acquire with `NodeConstructionFailed`, which every node class's
  failures include, an empty class's too, since no type sees a constructor's body. `read`, `state.value`,
  `useNode`, a dependency view's `node`, and `ctx.self<Room>()` answer the instance; the acquire's
  value is `instance.result`. The constructor is synchronous and runs outside Effect, the one
  exception to "authoring is Effect-only": state lives in the class, resources in the acquire, and
  reactions in live, by convention only.
- Effects belong to the node's second argument. The class body is synchronous wiring for
  consumers: boxes, computed values, plain fields and methods. A member that answers an Effect or
  a promise type checks, but no example, doc page or skill shows one, and nothing refuses it. Why:
  a consumer that holds the instance runs such a member outside the runtime, with no lane,
  timeout, scope or report, and an agent repeats what the docs show.
- An operation, refresh or live body reaches its own instance with `ctx.self<Room>()`, a type
  argument only: the call answers the instance the context holds, and the bodies' contexts have no
  `node`. The type argument is constrained by the base `Frond.Node` made, so a class of the same
  shape is accepted and is the author's to get right. Why: a call names the class where the
  compiler finishes the class before a body reads a member, so a body may answer a field of its own
  class; a property typed from the class does not, in a body that is not the first to touch it.
- `Frond.Operation`, `Frond.Refresh` and `Frond.Live` keep each body whole and read its input,
  output and failure only where a consumer uses them, and a body of the wrong shape (not a
  generator, a requirement beyond `Scope`, a live body that can fail) is refused by name where the
  class is first used, such as `runtime.handle` or `Dependency.on`. Why: anything typed from a
  body while the class is typed makes the class depend on itself once a body reads it. The
  helpers' bounds are `any`, under a Biome suppression the owner approved, for the same reason.
- A node's `name` is non-empty text with no whitespace, checked when the class is defined, and
  names one class per runtime: a second class under a claimed name throws a `TypeError` where it
  is named, while a fake runs under its original and claims nothing. Why: Tools and events tell
  nodes apart by name, and a hot reload starts a new runtime, so the check never meets a reloaded
  class.
- A node may carry `meta`, a host's own object typed by its `declare module "@frondruntime/core"`
  merge into `NodeMeta` and refused until one exists; `Frond.metaOf(Class)` answers it, through
  subclasses too. Frond reads nothing inside it and owns no field there, so it stays out of the
  definition, events, and inspection. Why: Tools such as an atlas or devtools build on it later,
  and core has no node kind.

## Dependencies

- A node declares its dependencies as a function of its key that answers a record, each entry
  named through `Dependency.on`, with the key for a keyed node and none for one without:
  `dependencies: Frond.Dependencies((key) => ({ transport: Dependency.on(Transport), shop:
  Dependency.on(Shop, { id: key.shopId }) }))`. A bare class is refused by the types, as are a key
  left out and a key handed to a node without one. Being a function lets a class name one declared
  below it, and the key is all it reads. The helper is required, and a bare function is refused at
  its line by a message naming it. Why: the call types `key` before any body is read; a bare
  function is typed later and, once a body reads its class, fails with an error about the acquire. The acquire and the operation bodies read each one as `ctx.dependencies.shop`.
  Why: One form for every dependency reads the same whatever the node's key.
- `Dependency.on` answers `KeyedDependency<C>`, typed by the class alone, and `ViewOf<N>` names
  one node as a dependent sees it, so a helper an acquire and a refresh share takes
  `Frond.ViewOf<typeof Session>`. Why: a type error about a dependency then prints
  `KeyedDependency<typeof Room>`, not the eight types the class carries.
- A dependency's view is `{ result, operations, params, refresh }`: the result of the incarnation
  the dependent read, its operations and its refresh, each call pinned to that incarnation, and its
  params as its handle reads them. `refresh` is there only when the dependency declares one. A call
  through a view whose incarnation is closing or ended answers `Interrupted` with `Evicted` at once,
  never queued.
- A dependency whose acquire fails fails its dependent's with `DependencyFailed`, a
  `Data.TaggedError` with `{ dependency, failure }`.
- A cycle in the declared dependencies is a defect, `DependencyCycle` with its `path`, whose message
  joins the path with ` -> `, raised before any acquire body on the path runs. A cycle is found per
  class and key, so a node may depend on itself at another key.
- A dependent incarnation is linked to a dependency when its read of it is posted, and the link ends
  when that incarnation ends; the dependency forgets the link once the dependent's close ends, so
  a dependency that stays quiet holds nothing of the dependents an evict ended. An evict of a dependency ends every dependent still linked to it,
  one still acquiring included, and a dependent's scope closes before the scope of the dependency it
  read.

## Params and refresh

- A node's params are what it fetches with and can change, beside its key: a page, a filter, a
  sort. A node declares its first params as `params: Frond.Params((key) => ({ page: 1 }))`, which
  also declares their type, the helper required as `Frond.Dependencies` is, and reads them as `ctx.params` in its acquire, its operations, and its refresh. The
  acquire, the operations, and the refresh are also handed the runtime's realm as `ctx.realm`.
- A node changes its params only through its refresh: `refresh: Frond.Refresh(function* (ctx)
  { ... }, { timeout })`, declared with the options an operation takes except `admission`. A
  node that declares params without a refresh, or an operation named `refresh`, is refused with a
  `TypeError` when it is defined.
- Every call site passes whole params, as 0.x passed args: there is no patch, no merge onto the
  first params, and no field reset by `undefined`. A refresh handed params aims at them; one handed
  none aims at the params of the refresh in flight that it joins, or else at the landed params. The first
  params serve only an acquire nobody handed params to: a dependent reading the node, or a plain
  `handle.read`. Optional fields inside the params are the author's to reconcile, and so is a host
  value such as a search param that means the same as a field left out; the runtime compares
  params only by their canonical text. Params are plain data and compare by that text, as a key
  does, and a field set to `undefined` is left out of it.
- A refresh runs in the node's lane as a `latest` call under the reserved name `refresh`, with no
  new incarnation, whose input is the params it aims at: it joins a refresh in flight that aims at
  the same params and supersedes one that aims elsewhere.
  There is no option to force a fetch.
- A refresh may be handed a function of the landed params instead of whole params, such as
  `handle.refresh((landed) => ({ ...landed, page: landed.page + 1 }))`, on a handle and on a
  dependency's view alike. With no refresh in flight it is called at once on the node's params.
  Otherwise it queues behind every refresh in flight and is called as its turn comes on the params
  that landed by then, or on the params before them when the refresh ahead of it failed; two such
  refreshes both run, in order. A refresh handed none joins the running refresh when one runs, else
  the newest queued, one handed a function included. A later refresh handed whole params supersedes
  it, as it would any refresh, except that once its turn has computed its params, one handed those
  same params joins it. A function that throws or answers no plain data ends that refresh in the
  typed `Defect`, whether it was called at once or in its turn, and leaves the params as they were.
  Why: a next-page refresh built from the params read before the refresh in flight lands asks for
  the page that refresh already fetched.
- `handle.aimedParams` is a read-only Sorus computed of the params the newest refresh in flight aims
  at, skipping one handed a function whose turn has not come, or else of `handle.params`.
- On a node with a value, the params a refresh aims at land when it succeeds and was not
  superseded; a failed or interrupted refresh leaves them as they were. A refresh on an `Idle` node,
  on one whose close runs, or on one still acquiring, aimed at the params that acquire fetches
  with, with no refresh in flight, waits for that acquire whatever waits on it; aimed at other
  params, on an `Idle` or closing node that no earlier read, call or refresh waits on, it sets the
  params at once and acquires with them, one fetch, and they stay whether that acquire lands or
  fails;
  behind an earlier request it is a call in the lane, run once the acquire lands; on a failed node
  it answers the failure. Why: params set at once ran a request issued before the refresh with
  params issued after it, while a refresh aimed at the params already fetched reorders nothing.
- One params value per node: it goes back to the key's first params when the node comes to rest
  `Idle`, and at `stop`.
- `handle.params` is a read-only Sorus computed of the landed params, and `handle.refreshState` is
  `Settled`, `Running`, `Failed` with the last failure, or `Defect` with the last defect, which
  stays until the next landing or the end of the incarnation. The params of a refresh still in
  flight on a node with a value are not exposed.
- A refresh body writes the result's boxes with `ctx.update(recipe)` into a Sorus stage the
  runtime opens as the body starts. The stage lands as the refresh settles, inside the job's update
  that lands the params and `Settled`, so a watcher sees the data and the params change together;
  a refresh that fails, is interrupted, or is superseded drops it. A recipe runs again as the stage
  lands, over the realm's values then, so it is a function of its `read`; one that throws there
  ends the refresh in that defect, with nothing landed and the params as they were. The runtime
  names Sorus's stage API in `runtime/stage.ts` alone, since that API changes with Sorus's rewrite.
- A refresh never cascades on its own: a node that wants its dependencies refreshed calls
  `ctx.dependencies.x.refresh` in its own refresh.
- A refresh body reads the node's live validity through the read-only computed at
  `ctx.validity.state`, so a paging refresh can reload every page when the held result is stale.
- A node declares how its value goes stale as `resultValidity`, an object so later policies and an
  expiry fit beside the first ones: `{ policy: "static" }` by default, `{ policy: "manual" }`, and
  `{ policy: "timeBound", staleAfter }`. A manual or time-bound node declares a refresh. Staleness
  is noticed by a read, never by a timer; a stale read answers the old value at once and starts
  one refresh. `invalidate` means "refresh the next time someone looks at this node": while
  something watches the node that is the next frame, so it refreshes at once; otherwise the next
  read does, and every mount of a component that shows the node through `useNode` or `useNodes` is
  one, a second beside a watching component included. A watched value is decided as each job on
  its instance ends: one left stale, not held, with no refresh in flight starts its refresh then.
  So a mark while a refresh waits in the lane, not yet begun, starts nothing more, since that
  refresh runs after the mark and lands it current; one already running, from the job that ordered
  its body, fetched before the mark, so the next starts once it lands; it knows by the count of
  marks it began with. Why: deciding at the mark alone ran a second refresh after a queued one landed. A failed stale refresh holds
  until the next `invalidate`, or until `staleAfter` has passed since it failed, so a render loop
  cannot hammer a failing fetch. `handle.validity.state` is a Sorus computed of `Current` or
  `Stale` with `staleAt`; `invalidate` is on `handle.validity`, on a dependency view's `validity`,
  and on an operation's `ctx.validity`, and absent from the type on a static node. An `Expired`
  state and `expireAfter` are left for later. No channel or publish marks a node stale, and a node
  that is not a dependency is marked from app code through its handle.
- Validity is a state machine of two states, `Current` and `Stale`, with named transitions:
  `invalidate` and `staleAfter` make the value stale, and a refresh landing and an operation's
  `confirm` make it current. There is no `Refreshing` state, since nothing knows ahead whether a
  call will make the value current, and a refresh a stale read asks for joins the one in flight.
  Each transition is a `ValidityChanged` event with the state it reached and what moved it, so
  devtools show why a value went stale; each incarnation's value lands `Current`, with no event,
  and a mark that moves nothing has none.
- An operation's body decides its node's validity itself, since some operations answer the new
  shape and some do not: `Frond.Journal.confirm` makes the value current as its stage lands,
  restarting `staleAfter`, and `Frond.Journal.invalidate` marks it stale as its stage lands.
  Operations take no validity option; the last word in a stage wins, and a mark from elsewhere
  after `confirm` keeps the value stale. `ctx.validity` holds only `state`; the
  `OperationValidity` type was removed.
- A word said in a stage goes into the innermost one and lands with it or not at all: a section
  that fails, dies or is interrupted marks nothing, and the caller invalidates through
  `handle.validity.invalidate`. A word said outside any stage applies at once. A refresh a landed
  `invalidate` starts on a watched node waits for the lane, so it runs once the body ends, and may
  run before the caller's fiber hears the answer.
- Two demands on one instance with conflicting params are an authoring error: the part of the params
  they differ on belongs in the key, so they name two instances. The runtime does not detect it;
  the later refresh wins. Of two refreshes that meet a node still closing with nothing before
  them, the earlier one's params are what the acquire after the close fetches with; the later one
  waits on that acquire when it aims at the same params, and otherwise runs in the lane once it
  lands.

## Live

- A node declares one live body, `live: Frond.Live(function* (ctx) { ... })`, handed the
  `result`, `self`, `key`, `dependencies`, `params`, `realm`, `publish`, `update`, and
  `subscribe`. It writes the result's boxes
  with `ctx.update` and calls its dependencies through their views; it never changes the node's
  phase.
- Live starts once per incarnation, after the acquire lands `Ready`, and never delays readiness. It
  runs in its own scope, which stays open until the incarnation ends and closes before the
  acquire's finalizers. A refresh that lands other params stops it and starts it again with them.
- Every Effect a live body yields fails with `never`: the body handles its own failures. A defect
  is reported to the scheduler and closes the run's scope, and the body stays stopped until the
  next start. A defect its own cleanup dies with when a close or a restart interrupts it is
  reported once too.
- Whether a live body works only while observed is the author's, through sorus-effect's
  `Program.whileObserved` or `Source.observeScoped`; the runtime holds no live demand. The body
  runs with the runtime's realm as sorus-effect's `RealmService`, so a program that reads the realm
  from the context, such as a schema decode that makes boxes, works in it as written.

## Channels

- Publish is synchronous and answers `void`: `ctx.publish(channel, value)` on every node context,
  and `runtime.publish(channel, value)`. It is never staged and never retracted, so when to publish
  is the author's call: a publish inside an operation whose call later fails is not taken back.
- Subscribe answers a scoped `Stream`, on the acquire and live contexts and on the runtime: a
  body's subscription ends with its incarnation or its live run, and the host's when its stream's
  run ends.
- A channel is consumed at an Effect boundary, in a fiber of the subscriber's own, never on the
  publisher's stack.

## Events

- The runtime's events are a built-in channel: each reader holds its own sliding queue, 1024
  events by default, and each emit site offers straight into the queues, so no event waits on a
  job's outputs, which a throwing Sorus watcher drops. `runtime.events` registers when its stream
  runs; `RuntimeOptions.sinks` are each a fiber reading their own queue, attached before the first
  job.
- A sink's failure is dropped where it is read, and the sink reads on: it never dies of its own
  failure, never fails the runtime, and nothing new reaches the scheduler's reporter.
- An event carries ids, declared names, and the instance's key text: the node's and an
  operation's names, the instance's `keyText`, the incarnation, the job, and a live run's ordinal.
  An incarnation is named by the job that acquired it, and jobs are counted once per runtime, so
  the number names one life of one node and needs no second id; it skips as other work takes jobs. Params, inputs, channel values, failures and
  defect messages do not appear. Why: devtools are not run on production data, so what they read
  is test data, and the key text names an instance across an evict where a number does not.
  The field is `keyText`, not `identity`: identity means object reference elsewhere, as an
  opaque input joins by identity, and a key is exactly what is not compared that way.
- The tags are a work trace and a value's validity, nothing else: `AcquireStarted` and `AcquireEnded`, `CallStarted`
  and `CallEnded`, `LiveStarted` and `LiveEnded`, `CloseStarted` and `CloseEnded`,
  `IncarnationEnded` with its reason, `ValidityChanged` with the state reached and its cause, and
  `WorkflowStarted` and `WorkflowEnded`, which carry the
  workflow's name and the run's ordinal in place of a node's ids, and on the end how the program
  and its `recover` ended. Every end, `CloseEnded` included, carries a `WorkEnd`: `Success`,
  `Failure`, `Defect` or `Interrupted`. No other state or availability events, since Sorus boxes own
  state, no caller-refused tag, and nothing about channel traffic.
- `seq` counts per runtime from 1, assigned at the emit, so a gap shows a reader's sliding loss;
  `at` reads the runtime's Effect `Clock`, so a test clock moves it. An end is the exit
  of the fiber that ran the work: `Defect` when it died, `Failure` for a declared failure, and
  `Interrupted` for an interruption alone, a body's own included, though its caller is answered a
  defect. Work a close gives up on at its time limit ends `Interrupted` as the close gives up,
  whatever its fiber's exit later; a defect its cleanup then dies with is reported. Why: the events
  end once every close has ended or been given up on, so a later end would come after them. A
  close ends as `Defect` when a finalizer it ran died or it ran past its time limit, and
  as `Success` otherwise; a live
  run's finalizer that dies when a refresh replaces the run is reported and marks no end. An end is
  emitted for a settle the kernel refuses too. An operation's stages land as their sections end,
  inside the body, so the `ValidityChanged` a landed word makes always comes before its call's
  `CallEnded`.
- Events are plain objects, with no Schema until a transport needs one.
- `runtime.inspect` lists the nodes that are not at rest, in the order each left rest: one at rest
  has nothing but its key to show.
- With no reader, an emit site costs one lookup and builds no event.

## Spans

- A runtime opens spans only when the context it starts in holds a tracer of the host's. Under
  Effect's default tracer it opens none, since a span there has no reader and cost a trivial
  acquire 44% and a trivial call 41% when measured.

## Workflows

- A workflow is `Frond.Workflow.define({ name, program, recover })`, run by
  `runtime.workflow(definition, input)`. The program is a function of the runtime the run belongs
  to and of the run's input, `program: (runtime, input) => ...`, and answers a plain Effect over its
  handles, failing only with a `ReadError`, so the run's answer is
  the program's exit, read by `Frond.runEffect` as any call is; there is no workflow service, node
  view, or stage call.
- A workflow stage holds nothing: each step lands as it would outside a workflow, and an evict's
  cascade is already one update. Held writes parked a lane on a decision another fiber owned in two
  earlier builds.
- The run is a fiber of the runtime's own: a caller that leaves ends only its own wait, and there is
  no cancel. A sign-out started by a component the sign-out unmounts must not stop between steps.
- The input is the program's second parameter, required at `runtime.workflow` when the program
  takes one and refused when it takes none, as an operation's input is. It never reaches events,
  spans, or reports, which name the workflow and the run's ordinal. Why: a flow such as "sign in
  as `name`" is a workflow too, gated against a sign-out and run in the runtime's context.
- One run per runtime: a run of a definition in flight or queued with an equal input joins it, and
  any other run queues in the order it was asked for. Inputs compare as an operation's `join`
  compares them: plain data by its content, anything else by identity. Joining is by the definition object, not its name: a
  caller is typed by its own definition, so two that share a name must never answer each other's
  value, and a display name needs no coordination across modules. A definition is declared once at
  module level; one made inside a component or a function is a new definition each time, so its
  runs queue rather than join. A run started inside a run of the same runtime is a defect that names
  the mistake, since it would wait on its own caller for good.
- `recover` is required and handed the program's cause, the runtime, and the run's input. It runs after a failure or a defect,
  before the next run, and never after a success or an interruption; its own failure reaches only
  the `WorkflowEnded` event.
- `stop` interrupts every run, queued ones included, with no `recover`, and waits for each before
  the runtime's scope closes; its callers answer `Stopped`.
- No evict of dependents only, no React hook, and no timeout: a handler runs
  `useRuntime().workflow(definition, input)` through `Frond.runEffect`, and a program bounds itself with
  `Effect.timeout`.

## Public surface

- A consumer reads a node's state through its handle's `state`, the Sorus computed the instance
  writes its projection to.
- Public surface v0 has the Effect face and `Outcome`, how work ended as a value, with
  `Frond.Outcome.getOrThrow` to turn one into its value or a throw.
- The promise face is one runner, `Frond.runEffect(effect, { signal })`, which runs a handle's
  read, call, or refresh, or any Effect built from them, to a `Promise<Outcome<A, E>>` that never
  rejects; there is no promise method on a handle, since its read, call, and refresh are Effects
  already. An aborted signal answers `Interrupted` with `Aborted`.
- A promise call enters a body through `Effect.tryPromise` or `Frond.fromPromise(tag, run)`, whose
  rejection or synchronous throw fails with `Frond.PromiseError<Tag>`: its `_tag` is the caller's
  literal tag, so `Frond.Failure.classify` and `Effect.catchTag` read it, its message is the tag
  alone, and its `cause` is the rejection. Interruption aborts `run`'s signal. Why: 0.x code migrates with a tag
  per call and no error class of its own.
- A defect is its own case on every outward face, never a failure: `ReadError`, `State`, and
  `RefreshState` hold `Defect` with what the work died of, and `Outcome` answers `Defect`. A
  failure keeps its type: a handle's `read` and `state` carry the acquire's failure, a call carries
  the operation's failure and the node's, and a refresh carries the refresh body's and the node's.
  A dependency that died fails its dependent with `DependencyFailed` holding the defect, and
  `useNode` throws a `Defect` state to the boundary as it does a `Failed` one. A body that fails
  with a `Defect` the runtime answered it, by yielding a call or read that died, ends in that
  defect, so a forwarded outcome matches the direct one; a forwarded declared failure stays the
  forwarding body's own failure, as its type says. Only the runtime's own defect faults are kept
  so; an app's error is never reclassified by its tag.
- `useNode` suspends through React's `use` on a read of the handle kept beside the handle, outside
  React, and that read runs to an answer even when the render that started it is discarded: renders
  a StrictMode or a concurrent render throws away start no acquire of their own, a hidden
  `Activity` pre-render starts the read, and the node is left warm for the next render.
- `useNodeRead` answers the node's `State` without suspending, for a component that shows loading
  and failure itself. An effect after commit starts the read of an `Idle` node, sharing the read
  `useNode` keeps, so a hidden `Activity` starts nothing, and it reads again after an evict while
  mounted. It throws only what no state says: a read answered `Stopped`, and a read or a refresh
  that died. `useHandle` is the provider runtime's `handle`: it starts no read and watches nothing.
- The React adapter takes `react >=19.2`, for `useEffectEvent`. It uses React's own APIs, with no
  workaround unless a benchmark shows a large win, and runs no Effect on a hot render path. Its
  tests run on `bun:test` with happy-dom and React's `act`, with no Testing Library, and fail on
  any `console.error`; they cover transitions, `useDeferredValue`, a form action through
  `useActionState`, `useOptimistic`, and `Activity`. A test compiles every exported hook and
  component with `babel-plugin-react-compiler`.
- `useNode` and `useNodeRead` take a node's arguments in one of four shapes, and leaving one out
  means none: `useNode(Session)`; `useNode(Orders, { shopId })`; `useNode(Orders, { shopId },
  params)` on a node that declares params and a refresh, where `Frond.Params.keep` in the params'
  place reads the params the node holds; and `useNode(Settings, Frond.Key.none, params)` for such a
  node without a key. The params, or `keep`, are required on such a node, and a node with params but
  no refresh takes none. `useHandle` takes the key only. `Key.none` and `Params.keep` are compared
  by identity.
- `useNodes` takes a map or a list of entries, each a node class and the arguments `useNode` takes
  after it: `useNodes({ orders: [Orders, { shopId }, Frond.Params.keep], desk: [Desk] })` answers
  a map, and `useNodes(shops.map((shopId) => [Orders, { shopId }] as const))` answers a list in its
  order, so a parent reads its rows' nodes at once where rows under one `Suspense` boundary would
  each wait on the row before. A map keeps its names and their order across renders; a list may
  change. It starts every read before it waits on any, so the nodes acquire side by side, and
  waits on all their reads together. `Preload` takes a list of such maps or lists as layers, as 0.x did: `<Preload nodes={[layer1, layer2]}>` reads a layer only once the
  layers before it are `Ready`, then renders its children. A fallback that knows its node recovers
  it with `useHandle(Node, key).retry`; a lookup from a thrown value to its handle is a slice of its
  own. `usePublish(channel)` is the provider runtime's `publish` on one channel:
  a synchronous function answering nothing, the same on every render with the same runtime and
  channel, for an event handler to call.
- Frond memoizes nothing a component passes, as React memoizes nothing passed to a hook: no freeze,
  no cache. The key compares by key text in `handle`, and everything after it by handle identity.
  Params trigger the refresh effect by params text, from `@frondruntime/core/adapter`, and by
  the node becoming `Ready`, and the effect compares that text with the node's landed params: only
  a different text, or a refresh in flight, refreshes. A hook keeps what each node last asked for
  only while it is shown and forgets it when hidden or unmounted, so params written inline refresh
  nothing and need no memo, and a component hidden by `Activity` asks again when shown. On an `Idle` node the kept read is the refresh with those
  params, so the first fetch uses them. On a node with a value the component keeps rendering the
  value it has instead of suspending.
- Every published package that takes Effect as a peer takes `effect >=4.1.0 <5.0.0`, with no cap
  on a minor, even where it imports a module Effect marks unstable such as `effect/socket`: a
  minor that breaks one is fixed in the next release. The floor is Sorus's, whose `sorus-effect`
  takes `^4.1.0`.
- `Runtime.start` and `makeRuntime` are Effects that capture the caller's context as they are made,
  so every acquire, close and finalizer runs in the app's services.
- `Frond.Runtime.start` takes `replace`, as `Testing.start` does, so an app can run a fake in a
  node's place for a demo or offline mode. `Frond.Runtime.replace`, the same
  function as `Testing.replace`, makes one from the main entry, since a variant of an app that runs
  on fakes is app code, which imports no test harness. `Testing.ready` stays a test helper.
- Any node can be replaced, and a fake takes no dependencies. Why: a fake's usual job is to stand
  in for a whole subgraph and drop its setup. Reading another node's dependencies from outside is
  a compile error, since `dependencies` is protected: it ties the reader to how that node is
  built. Past the type check, on a replaced node reading a name from them throws a `TypeError` that names
  the replacement. So does listing or copying that record, so no copy comes out empty. The record is
  no own property of the instance, so what walks, compares, or serializes the instance still works.
  The original's declaration never runs for a replaced node, and the main entry names no
  `Replacement` type.
- `Frond.Sensitive` is the 0.5 helper over Effect `Redacted`: `seal`, `unseal`, which throws once
  the value was wiped rather than answer `undefined`, `wipe`, and `isSealed`. `Frond.Private` is
  1.x: a result is one object per incarnation that the author writes in place, so a private field
  or a closure holds a node's internals, and nothing replaces the result to need a `carry`.

## Devtools

- Devtools and the hub are for development only, and the name is the guard: every devtools export
  that runs code in an app ends in `_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, as the attach
  export `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED` does. Nothing attaches by
  itself, with no no-op build and no check of the environment. Why: a call left in a production
  build reads as a mistake wherever it stands, and an explicit call hides no behavior.
- The hub has write tools: `evict`, `retry`, `invalidate`, `refresh`, and `call_operation` with
  input the agent chooses, each through the instance's handle and only on node classes the app
  offers at attach. Each answers the outcome and where to read what it did from. Each names the
  runtime by its `runtimeId` as well as its attachment name, and the hub refuses an action whose
  runtime another has replaced under that name, since incarnation numbers restart; the hub's read cursor is its
  own record index, which keeps counting across such a replacement, never an event's `seq`.
- `expected`-class failure reports reach the devtools log: the tap's reporter asks for them, and a
  reporter that does not ask, as a production tracker does not, still receives `report`-class
  ones only. Why: an expected failure, such as a sign-in the app asks for on screen, is what an
  agent needs to explain an error it sees.
- An agent reads Sorus state in depth through the hub: `read_node` with `sorus: "deep"` shows each
  source in a node's value as Sorus's `inspect` does, and an app that attaches with
  `sorus: { writes: true }` has its landed updates in the hub's log, before and after, each source by
  every instance that holds it. The log is off by default. Why: a snapshot cannot say what changed
  a value, and the app pays for looking through its nodes' values after each update. Both use what Sorus already exports, with no change in core.
- An attachment redials `reconnectDelay` after a connection that opened ends, and after each dial
  in a row that never opened it doubles the wait, up to 16 times `reconnectDelay`, with no option
  of its own. Why: the browser prints a line for every refused dial and no script can silence it,
  so dialing less is the only way to keep the app's console readable while no hub runs.
- `frond-hub --record <file>` has the owner write a header line with the format, the protocol
  version and its ring size, then every `Observed`, requests and the snapshot, Sorus and action
  answers included, one per line. Why: the header lets a replay refuse a recording of another
  version and gives it the ring size its counts depend on, and keeping every line leaves no filter
  that could drift from what the hub applies. Only the owner records: it opens the file once its
  port is bound, empties it and sets it to mode 0600, and a follower given the file leaves it alone
  and says so on stderr. Why: every session shares one MCP entry, so a later session must keep its
  tools and must not truncate the owner's file, and only the owner sees frames.
- `frond-hub --replay <file>` binds no port and serves the recording on stdio only; its state
  reads and write tools answer `RuntimeDetached` with the hub's own message, and it drops only a
  last line cut short, failing on any other line that does not read. Why: a replay on a port would
  make the next live session its follower, and a kill can cut only the last line, while skipping
  another would answer differently from the owner.
