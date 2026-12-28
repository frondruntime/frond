# Frond 1.0 vocabulary

One name per concept, so a reader who learns a word once reads it the same way in code, prose,
tests, and comments. A word in the Rejected column is not used for that concept. A row is added
in the change that brings the concept's first caller, so this page lists only what the workspace
defines today. Each Defined in path is relative to its group's base path.

## Kernel

Base path: `packages/core/src/kernel/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `Cell` | `cell.ts` | One instance's state machine: its phase and its incarnation. | subject, store, atom |
| `step` | `cell.ts` | Applies one intent to a cell and answers the next cell with the orders to run. | |
| `emptyCell` | `cell.ts` | The cell before its first intent: `Empty`, incarnation 0, no demand. | |
| `Phase` | `cell.ts` | Where the cell stands: `Empty`, `Acquiring`, `Ready`, `Running`, `Failed`, `Closing`, or `Disposed`. | status, read state |
| `Intent` | `cell.ts` | One input to `step`, from `Demand` to `Closed`. | |
| `Handler` | `cell.ts` | One intent's transition, which answers the next cell and pushes its orders. | |
| `Order`, `Orders` | `cell.ts` | One thing a step asks the interpreter to do, and the list of them in the order they run. | |
| `WaiterAnswer` | `cell.ts` | What the kernel tells one waiter for the value, as an `AnswerWaiter` order: `Read`, `Failure`, or `Interrupted`. | |
| `CallerAnswer` | `cell.ts` | What the kernel tells one caller of a call, as an `AnswerCallers` order to a list of callers: `Failure`, `Exit`, `Interrupted`, or `Rejected`. | |
| `answerWaiters`, `answerCallers`, `callers` | `answer.ts` | Order one answer to a list of waiters or of callers, and list the callers still waiting on a set of calls. | |
| `Exit` | `cell.ts` | How an acquire's or a call's job ended: `Success` with its value, which only an acquire commits, `Failure`, or `Interrupted`. | |
| `Closed` | `cell.ts` | The intent a close's end is reported with, stamped with the close's job. | |
| `Call` | `cell.ts` | One admitted call: its id, operation name, its kind (operation or refresh), the canonical text of its input, admission, the callers that own it (its placer first, each removed in the step that answers it or that hears it leave), and whether it was superseded. | |
| job | `cell.ts` | A numbered piece of work the phase runs; its id is the one stamp a settle must match. | |
| `Mint` | `cell.ts` | What a step calls as it starts a job, answering an id no earlier job had: the runtime holds the one count every instance shares, so a job id is unique in its runtime. | |
| `waiters` | `cell.ts` | The ids that demand readiness, held by `Acquiring` and `Closing`. | |
| `Waiting` | `cell.ts` | The waiters and inbox a phase that waits for an incarnation holds. | |
| `inbox` | `cell.ts` | The admitted calls waiting for the running call or the acquire to end, held by `Acquiring`, `Running`, and `Closing`. | |
| `incarnation` | `cell.ts` | The current or last incarnation, named by the id of the job that acquired it: unique in its runtime and rising, though not by one; 0 before the first. | epoch |
| `demandOf` | `demand.ts` | A cell's demand, its phase's waiters and inbox, derived, not stored. | |
| `hasValue`, `Valued` | `value.ts` | Whether the phase carries a value, which only `Ready` and `Running` do, and those two phases. | |
| `Admission` | `admission.ts` | How a call meets one of the same name in flight: `queue`, `reject`, `join`, or `latest`; `join` and `latest` join only a call made with the same input. | AdmissionMode, policy, strategy, group |
| `optimistic` | `journal.ts`, `runtime/journal.ts` | A `Journal.stage` option: the stage opens visible, so its writes show while its section runs; a failed section takes them back as it fails. | `visible` (Sorus's stage option, not the journal's), guess, preview |
| `admit` | `admission.ts` | Places a call by its admission and answers the inbox, the running call, the refusals, and whether to interrupt. | schedule, dispatch |
| `Admitted` | `admission.ts` | What `admit` answers. | |
| `Releasing` | `cell.ts` | A running call whose incarnation ended while its body still ran, held on `Closing` or `Disposed`, with or without callers: its job, its callers, the reason they are answered with, and the close it waits under. | |
| `Released` | `cell.ts`, `job.ts` | The order a step gives when a releasing call ends, at its own `Settled` or at its close's limit: the interpreter drops its stage and records its end. | |
| `lands` | `lane.ts` | Whether a call's settle lands what its body did: still the running call, not superseded, and with a caller left unless it is a refresh. | may commit |
| `ending`, `deserted` | `admission.ts` | Whether a call's job was already interrupted: superseded, or deserted, an operation every caller left; a refresh is the node's own, so its callers leaving never deserts it. Admission meets such a call as finished work, and the runtime does not count it as a refresh in flight. | |
| `acquire` | `close.ts` | Starts an incarnation with the waiters and inbox it is handed: mints a job, names the incarnation by it, and orders an `Acquire` job of that id. | |
| `toEmpty` | `close.ts` | P2, the one way a transition enters `Empty`: with demand it acquires instead. | |
| `close` | `close.ts` | Ends the incarnation: what waits on it is answered with the reason, and its scope closes as a job. | |
| lane | `lane.ts` | The running call and the inbox behind it, with the transitions for `Call`, `Abort`, and `Settled`. | permit |
| `toReady` | `lane.ts` | P1, the one way a transition enters `Ready`: with a queued call it runs that call instead. | |
| `Scheduler`, `makeScheduler` | `scheduler.ts` | The runtime's one scheduler: runs each job as a task of the poster's Effect dispatcher, off the stack that posted it, and keeps no queue of its own. | |
| `Job` | `scheduler.ts` | A job the scheduler runs. | |

## Runtime

Base path: `packages/core/src/runtime/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `Projection` | `projection.ts` | What a consumer reads of a cell: `Idle`, `Pending`, `Ready` with the value, `Failed` with the failure, or `Defect` with the defect. | status, read state |
| `project`, `sameProjection` | `projection.ts` | Projects a phase, and tells whether two projections are ones a consumer cannot tell apart. | |
| `Instance`, `newInstance` | `instance.ts` | One cell with its state box and the interpreter that carries out its orders, and the function that makes one, forking its work in the context it is handed and adding its close fibers to the runtime's one set; it holds no scope. | |
| `InstanceOptions` | `instance.ts` | What an instance is made from: the host's realm and scheduler, the acquire, the operations, how to resolve its dependencies, and the runtime's one job count and close set. | |
| `ResolvedDependency` | `instance.ts` | One declared dependency as the runtime resolved it: the name it was declared under, its node's name, its instance, and its operation names. | |
| `Link`, `Lifetime` | `incarnation.ts` | One dependent incarnation as a dependency holds it, which the dependency's evict ends; and an incarnation's number, whether it ended, and the latch its close settles. | edge, subscription |
| `Linked` | `answer.ts` | What a dependent's read of a dependency answers: the value and the incarnation it came from. | |
| `Commits` | `job.ts` | The state box writes one job gathers across instances, written in one Sorus `Realm.update`. | |
| `ReadError` | `answer.ts` | Why a read or a call ended without a value: `Failed` with the acquire's or the body's failure, `Defect` with what the work died of, or `Interrupted` with a reason. | |
| `Fault`, `faultOf` | `answer.ts` | How work that did not succeed ended, `Failed` with its failure or `Defect` with its defect, as the kernel stores it; and the function that reads one from an Effect cause. | |
| state box | `instanceState.ts` | The one Sorus box an instance writes its projection to, once per job, before any reader resumes. | |
| `InstanceState`, `makeInstanceState` | `instanceState.ts` | The one record an instance's parts share: what is fixed when it is made, its boxes, and the fields its jobs change; and the function that makes it. | |
| `fork` | `instanceState.ts` | Forks an effect in the runtime's context, on that context's scheduler, after a microtask that leaves the job's stack, so no fiber an instance starts runs on it. | |
| `Jobs`, `InstanceJobs` | `job.ts` | How an instance's parts reach its cell, each intent posted as one job that steps it; and the job interpreter that runs each such job, carries out its orders, and writes the projection last. | |
| at rest, `rest` | `instanceState.ts` | Of a node: its cell is `Empty`, never acquired or come back there, so it holds its key's first params and nothing of its last life; `rest` forgets that life as the cell comes back to `Empty`. The instance stays, one per node class and key. | destroyed, gone |
| resident | `runtime.ts`, `instance.ts` | Of a key's record: its node is not at rest, so the runtime holds it strongly and `inspect` lists it; one at rest is held weakly, through its handle. | |
| `InstanceValidity`, `noValidity` | `instanceState.ts` | Whether the value an instance holds is `Current`, counted from when it was last made current, `Stale` since `at`, or `Held`, stale with a refresh that failed at `heldAt`, which starts no other until the hold lifts; and the validity of an instance with no value. `ValidityState` shows `Held` as `Stale`. | `staleAt`, `heldAt`, `currentFrom` as fields of their own |
| `Incarnation`, `startAcquire`, `startLive`, `startClose`, `interruptUnstarted` | `incarnation.ts` | An incarnation's scope, acquire fiber, lifetime, dependency views, and live run; and the lifecycle that starts its acquire and its live body, interrupts what has not started, and closes it. | |
| `LiveRun` | `incarnation.ts` | One run of a node's live body: its scope, its fiber, and the owner of its subscriptions, all ended when the run stops. | |
| `Channels`, `makeChannels` | `channels.ts` | One runtime's channels: which subscription queues each channel reaches, the host's `publish` and `subscribe`, and the subscribe of a body owned by an incarnation or a live run. | |
| `Owner` | `channels.ts` | The subscriptions one incarnation's acquire or one live run made, detached and ended together. | |
| `Events`, `makeEvents` | `events.ts` | One runtime's events: the channel they ride, the `seq` they take, the `events` stream, the sinks it attaches, and each instance's trace. | |
| `Inspected`, `InspectedBase`, `InspectedState`, `Inspection`, `inspect` | `inspection.ts` | One instance as `runtime.inspect` reads it, what every entry holds and what its state adds, the list of every instance not at rest in the order each last left rest, and the runtime method that answers it: read at the call from what the runtime keeps, running no author code, and empty once `stop` began. Public as `Frond.Inspected` and `Frond.Inspection`. | |
| `InstanceAddress` | `inspection.ts` | An instance as an inspection names it among an entry's `dependencies`: its node's declared name and its key text. | instance ordinal |
| `InstanceReading`, `readInstance`, `Made` | `inspection.ts` | One instance's part of an inspection, read from its own state, and the function that reads it; and an instance as the runtime made it, with its node's name and key text. | |
| `Trace`, `silentTrace` | `events.ts` | What an instance's emit sites call, each emitting only while someone reads the events; and the trace of an instance no runtime reads, which emits nothing. | |
| span, `Spans`, `spansOf`, `noSpans` | `spans.ts` | One piece of an instance's work as a tracer sees it: `Frond.acquire`, `Frond.call`, `Frond.live` or `Frond.close`, opened in the work's fiber and ended with its exit less any success value, carrying the runtime's id and its events' ids; what wraps an instance's work in them and puts the same ids on its log lines, made per instance, opening spans only when the runtime has a tracer (`opens`), and the spans of an instance no runtime made, which opens none and annotates nothing. | |
| workflow span, `WorkflowSpans`, `workflowSpansOf`, `noWorkflowSpans` | `spans.ts` | A workflow run as a tracer sees it: `Frond.workflow` around its program and `Frond.recover` around its recover, each a root carrying the runtime's id, the workflow's name and the run's ordinal, which its log lines carry too; a call whose body the program starts hangs off the program's span. | |
| where, `Where`, `whereOf` | `spans.ts` | The ids that place one incarnation of an instance, `frond.runtime.id`, `frond.node` and `frond.incarnation`, which its spans and the log line of a defect it reports both carry. | |
| `makeReports`, `InstanceReports`, `WorkflowReports`, `Occurrence` | `reports.ts` | Builds and files one report per failed acquire, call, refresh, live run, close, workflow program or recover where its work ends, classified by its failure's class or a wrap in its body, and hands each `report`-class one to the reporters once; a dependent's `DependencyFailed` is filed under its dependency's report. | |
| `occurrenceOf` | `answer.ts` | A failed exit made anew for one occurrence, so a body that ends with an exit shared across runs still files a report of its own. | |
| `withCallerSpan` | `spans.ts` | Reads the span current on the calling fiber where a call or a refresh is made, so its body's span hangs off it. | |
| `Caller` | `instanceState.ts` | A caller still waiting: its resume, and the span current where it made its call. | |
| runtime id, `mintRuntimeId` | `spans.ts` | `runtime.id`, `runtime_<n>_<6 hex>`: `n` counts the process's runtimes from 1 and the hex is random; it tells runtimes apart on spans and in a devtools `Hello`, and no event carries it. | |
| `CallRecord`, `calls`, `callAt` | `instanceState.ts` | One running call's record, kept in the instance's `calls` map by the job that runs it, from the fork of its body until the call ends at its settle or as its close gives up at the limit: its fiber, whether its body started, its stage, its last validity word, its name, incarnation and span; and where the call ran, which its reports name. | `running`, `heldCalls` |
| `startCall`, `interruptCall` | `call.ts` | What starts and interrupts the bodies of the lane's calls. | |
| `demand`, `place` | `request.ts` | A reader's demand and a caller's call as they are posted, each with the cleanup that ends its wait: a reader that leaves leaves the acquire running, and a call ends once its last caller has left. Either one that leaves before its job runs starts nothing. | |
| `routeRefresh` | `refreshRouting.ts` | Where a refresh goes, decided in its job. | |
| `land` | `landing.ts`, `runtime/journal.ts` | Making a stage's writes the committed value: a refresh's call stage lands with its params as the refresh settles; an operation's journal stage lands as its section succeeds. Every other end drops the stage, and a failed refresh records its failure. | |
| `Workflows`, `makeWorkflows` | `workflows.ts` | One runtime's workflow runs: the run each name has in flight or queued, the newest run the next one awaits, the marker a nested start reads, and the `stop` that interrupts them all. | |
| `WorkflowTrace` | `events.ts` | What the runtime's workflow runs call to emit `WorkflowStarted` and `WorkflowEnded`, each only while someone reads the events. | |
| `Runtime`, `makeRuntime` | `runtime.ts` | One realm, one scheduler, and one record per node class and key for the runtime's whole life, made on first use, whose instance only a read, a call or a refresh acquires; and the Effect that makes one on a scheduler the caller made, capturing the caller's context. | |
| `start` | `runtime.ts` | The Effect that makes a scheduler and runtime in the caller's context; the public `Frond.Runtime.start`. | |
| `RuntimeOptions`, `RuntimeHost` | `runtime.ts` | What `start` takes, the host's realm among it, and what `makeRuntime` takes, the realm, a scheduler and `replacements`. | |
| `Calls` | `runtime.ts` | A node's operations as a consumer calls them, on its handle's `operations`: each takes its input and answers an Effect of its output. | |
| `Handle`, `handle` | `runtime.ts` | One node instance in one runtime as a consumer holds it, its `state`, `read`, `evict`, `retry`, `operations`, `params`, `refreshState`, `busy`, `landedAt`, `revision`, `validity`, and `refresh` when its node declares one; and the runtime method that answers the same handle for a class and key on every call. | |
| `busy` | `runtime.ts`, `job.ts` | Whether work is in flight on a node: an acquire, a call or a refresh from its admission to its settle, a call an evict ended until it has released, or a read, call, refresh or retry waiting through a close for the acquire after it. Derived from the cell by each job, never stored. | loading, pending, `isFetching` |
| `resultValidity`, `ResultValidity`, `ValidityPolicy` | `node.ts`, `validity.ts` | How a node's value goes stale: `static`, `manual`, or `timeBound` with `staleAfter`. | `freshness`, `staleness`, `cachePolicy` |
| `validity`, `ValidityState`, `invalidate`, `confirm`, `ValidityChanged`, `ValidityCause` | `validity.ts`, `runtime/validity.ts`, `event.ts`, `journal.ts` | Whether a node's value is `Current` or `Stale` from `staleAt`, as a reader sees it, the two transitions that move it, and the event each move emits with what moved it; `invalidate` is on a handle, a dependency's view, and `Frond.Journal`, where `confirm` also marks it current as its stage lands. | `markStale`, `markCurrent`, `Refreshing`, `expire` (kept for a later expiry) |
| `landedAt`, `stampLanding` | `runtime.ts`, `instanceState.ts` | When the value a node holds last landed, by its acquire or a refresh, in epoch milliseconds from the runtime's `Clock`, each stamp later than the one before; and what stamps it. | `loadedAt`, `committedAt`, `updatedAt` |
| `revision` | `runtime.ts`, `instanceState.ts`, `operation.ts` | How many times a node instance's value or part of it has landed: each landing `stampLanding` stamps and each journal stage that lands; `handle.revision` reads it and an operation body's `context.revision` holds it as the body starts. | `version`, `generation`, `etag` |
| `stop` | `runtime.ts` | Stops the runtime: turns publish into a no-op and ends every subscription, posts each instance's dispose and interrupts its unstarted acquire, then interrupts every workflow run and waits for each dispose and for every close in the runtime's one close set; answers once those have ended. | |
| `StopPhase` | `runtime.ts` | How far a runtime is from its end: `Running`, `Stopping` while the shutdown `stop` began runs in its fiber, and `Stopped` once it ended. | `closing`, `stopped` |

## Node

Base path: `packages/core/src/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `Node` | `node.ts` | The node factory: takes a name and an acquire body and makes the base class a node extends. | |
| `NodeClass` | `node.ts` | A class the node factory made, typed by its acquire's value and failure, its operations, and its key; a token the runtime looks up, not an Effect key. | |
| `NodeDeclaration`, `NodeBehavior` | `node.ts` | The node factory's two arguments. The declaration is types and data: the name, the `key`, the `result` type, the `dependencies` function, the first `params`, and the validity policy. The behavior is the Effect bodies: the acquire, the `operations` record, the refresh, and the live body. | `NodeSpec` |
| `Result.type`, `ResultType` | `result.ts` | A node's declared result type, which types every body's `ctx.result`. | |
| `DeclaredOutsideItsNode` | `operation.ts` | What a body reads as its result when it is declared outside a node's behavior, so such a body is refused by name. | |
| `NodeContext` | `node.ts` | What an acquire body is handed: its instance's `key` and `params`, the runtime's `realm`, the views of its dependencies, `publish`, and `subscribe`. | |
| `Definition`, `definitionKey` | `node.ts` | What the runtime reads from a node class, its name, whether it has a key, its dependencies, acquire, operations, refresh, and live body, and the key the class keeps it under. | |
| `LiveDefinition` | `node.ts` | A live body as the runtime runs it, whatever params and dependencies it was declared with. | |
| `Operation` | `operation.ts` | A node's one change concept: an Effect body run in the node's lane under the admission it names. | action, mutation, command |
| `Operation` | `operation.ts` | Declares one operation from its body and options, placed in a node's `operations` record. | `OperationFactory` |
| `OperationContext` | `operation.ts` | What an operation body is handed: the incarnation's `result`, its instance's `key` and `params`, the runtime's `realm`, the views of its dependencies as its acquire read them, `publish`, `validity.state`, and `self<Room>()`, its node's instance typed as the class named. It holds no `update`: an operation writes through `Frond.Journal`. | `ctx.node` |
| classification, `Frond.Failure.Classification` | `failure.ts` | How a failure is reported: its recovery, its reporting, the fields of its own safe to send, and its fingerprint group. | failure entry, failures map |
| `Frond.Failure.Tagged`, `Frond.Failure.SchemaTagged` | `failure.ts` | The bases of an app's error whose classification is a required argument of its class. | |
| `Frond.Failure.classification` | `failure.ts` | The method an error class answers its classification by, which the bases install. | |
| wrap, `Frond.Failure.classify` | `failure.ts` | Classifies the failures of the Effect it wraps in a body, by tag and with a `default`, through a label on the cause. | failure annotation |
| `Recovery`, `Reporting` | `operation.ts` | Whether a new attempt can succeed, and where a failure goes. | |
| `Dependencies`, `NoDependencies` | `dependency.ts` | The dependencies a node declares, by the name its acquire reads each under, each a node class or a node at a key, and those of a node that declares none. | |
| `Frond.Dependencies`, `DeclaredDependencies` | `dependency.ts` | The required call around a node's `dependencies` function, `Frond.Dependencies((key) => ...)`, which types `key` from the node, and what it answers. | |
| `Dependency`, `KeyedDependency` | `dependency.ts` | `Dependency.on(node, key?)`, which names every dependency, at its key for a keyed node, and what it answers, typed by the class alone. | |
| `ViewOf` | `dependency.ts` | One node as a dependent sees it: `ViewOf<typeof Session>`. | |
| `DependencyView`, `DependencyViews` | `dependency.ts` | One dependency as its dependent sees it, its incarnation's `result`, its `operations`, its `params`, and its `refresh` when it declares one, and the views of all of a node's dependencies. | `NodeReference` |
| `ErasedView`, `ErasedViews` | `dependency.ts` | A view, and a node's views, as the runtime builds them, whatever node each was declared for. | |
| `DependencyFailureOf` | `dependency.ts` | The failure a node's dependencies add to its acquire's: `DependencyFailed`, or none when it declares none. | |
| `DependencyFailed` | `dependency.ts` | A dependency's acquire failed, so its dependent's could not start: the dependency's name and its failure. | |
| timeout | `timeout.ts` | How long a body may run once it starts, declared on that body alone: `timeout` in an acquire's, an operation's, or a refresh's options. Nothing has one it did not declare. A close's limit is `closeTimeout`, the runtime's or the one an acquire's options declare in its place. | deadline, `driverTimeouts` |
| `TimedOut` | `timeout.ts` | The typed failure of a body that ran past its declared timeout, with that timeout; the body was interrupted and its cleanup ran. | `DriverOperationTimedOut`, `TimeoutError` |
| `TimedOutOf` | `timeout.ts` | The failure a declared timeout adds to a body's: `TimedOut`, or none when it is `"unbounded"`. | |
| `Timeout`, `"unbounded"` | `timeout.ts` | What an acquire or an operation must declare: a duration, or `"unbounded"` for no bound. | `"Infinity"`, optional timeout, default timeout |
| `Bound`, `Frond.timeout` | `timeout.ts` | A finite duration; and the function that bounds one step of a body by it with `TimedOut`. | |
| `DependencyCycle` | `dependency.ts` | The defect for declared dependencies that reach a node again, with the path from the first repeat back to it. | |
| `Key`, `KeyType` | `key.ts` | `Key.singleton()` and `Key.structure<K>()`, one of which every node declares as its `key`, and what they answer: the key's type and how keys name instances. | `Key.type` |
| key | `key.ts` | What names a node instance among its class's: the plain-data value a caller names it with, `{ shopId }`. The instance keeps a frozen copy. | key args |
| key text, `keyText` | `key.ts`, `event.ts`, `inspection.ts` | The text two keys that hold the same data share, which names the instance, `""` for a singleton; `keyText` makes it or throws a `TypeError`. Events, inspect and the hub carry it as `keyText`. At most 2,048 characters, from a key nested at most 32 levels. | identity, identity text, fingerprint, id, hash, key string, serialized key |
| `Key.none` | `key.ts` | What a hook takes in the key's place for a node without a key that declares params: `useNode(Settings, Frond.Key.none, params)`. | `Args.none` |
| `PlainData` | `key.ts` | A key, params or operation input type made only of plain data; anything else reads as `never`. | `KeyData` |
| `PlainObject` | `key.ts` | A params type that is a plain object at the top, as the runtime takes params; a primitive, `null` or an array reads as `never`. | |
| `KeyArguments` | `key.ts` | The key arguments a node takes after its class: none when it has no key. | |
| `Canonical`, `canonicalOf` | `key.ts` | Plain data in its canonical form, the text that compares it and its frozen copy, and the function that makes it for one `PlainKind` or throws a `TypeError`. Key text, params text and input text are the texts of a key's, params' and an operation input's canonical forms. | `CanonicalKey`, `CanonicalParams` |
| `PlainKind`, `plainText` | `key.ts` | What canonical plain data belongs to, a key, params or an operation's input, and the function that makes its text alone or throws a `TypeError`. | |
| `noValue` | `key.ts` | The canonical form of no value, the empty text: the params of a node that declares none, or the input of a call made without one. | `noParams` |
| params | `params.ts` | What a node fetches with and can change, beside its key: plain data, passed whole, first given by its `params` function and changed only by a landing refresh. | args |
| params text | `params.ts` | The text two params that hold the same data share, made as key text is; `paramsText` makes it or throws a `TypeError`, and adapters import it from `@frondruntime/core/adapter`. | params string, serialized params |
| `Frond.Params`, `DeclaredParams` | `params.ts` | The required call around a node's `params` function, `Frond.Params((key) => ...)`, which types `key` from the node, and what it answers. | |
| `Params.keep` | `params.ts` | What a hook takes in the params' place to read the params the node holds and refresh nothing. | `Params.none` |
| refresh | `refresh.ts` | A node's one way to fetch its value again into the result its acquire made, with no new incarnation, and to change its params. | setParams, updateParams |
| `Refresh`, `RefreshOptions` | `refresh.ts` | Declares a node's refresh from its body and options, and the options it takes beside its body. | `RefreshFactory` |
| `RefreshContext` | `refresh.ts` | What a refresh body is handed: an operation's context, with the params it aims at, and `update`, which stages its writes. | |
| `CallStage` | `stage.ts` | The hidden Sorus stage a refresh body's `update` writes into: it lands with its params as the refresh settles successfully, and is dropped when it does not land. | `RefreshStage` |
| `Journal`, `Stage`, `StageOptions` | `journal.ts`, `runtime/journal.ts` | How an operation body writes its node's result: `Journal.stage(section, options)` opens a Sorus stage and hands the section its `Stage` handle, `Journal.update(stage, recipe)` writes into it, and `Journal.invalidate` and `confirm` go into the innermost stage. A stage lands as its section succeeds and drops as it fails. | `context.update` (for operations), `Block`, `Journal.land` |
| `RefreshCall` | `refresh.ts` | A refresh as a consumer calls it: with the whole params it aims at, with none to fetch again at the params in flight, or with a function of the params that land before its turn. | |
| live | `live.ts` | A node's long-running work, started once per incarnation when its acquire lands `Ready` and ended with the incarnation; it writes the result's boxes and changes nothing of the node's lifecycle. | subscription, effect |
| `LiveContext` | `live.ts` | What a live body is handed: a refresh body's context, the `result`, `key`, `dependencies`, `params`, `realm`, `publish`, and `update`, with `subscribe`. | |
| `RefreshState` | `refresh.ts` | Where a node's refreshes stand: `Settled`, `Running`, `Failed` with the last failure, or `Defect` with the last defect. | |
| channel, `Channel` | `channel.ts` | What carries values of one type from whoever publishes them to whoever subscribes, inside one runtime; `Frond.Channel.define<A>(name)` makes one, and the object it answers is the channel. | |
| `Publish`, publish | `channel.ts` | Hands a value to every subscription a channel has at that moment and answers nothing: `ctx.publish` on every node context, and `runtime.publish`. | |
| `Subscribe`, `SubscribeOptions`, subscription | `channel.ts` | The `Stream` of the values published on a channel while it lasts, on the acquire and live contexts and on the runtime, and its `capacity`, how many values its sliding queue holds. A body's subscription stream is single-use: one run reads it, and a run that ends releases it; each run of the host's subscribes anew. | |
| event, `RuntimeEvent` | `event.ts` | One entry of the runtime's work trace, read from `runtime.events` or by a sink: a start or an end of an acquire, a call's body, a live run, a close or a workflow's run, or an incarnation's end, carrying ids and declared names only. `seq` is its place in its runtime and `at` the clock's time at its emit. | |
| `WorkEnd` | `event.ts` | How a piece of work an event ends ended: `Success`, `Failure` with a declared failure, `Defect` when it died, or `Interrupted`; a close ends as `Defect` when a finalizer it ran died. | |
| `RecoverEnd` | `event.ts` | How a workflow run's `recover` ended: `NotRun`, or a `WorkEnd`. | |
| workflow, `Workflow`, `WorkflowSpec` | `workflow.ts` | Host work over several nodes in steps, such as sign-out: a `name`, a `program` over the handles of the runtime it is handed and the run's input, and a `recover` handed the program's cause and the input; `Frond.Workflow.define` makes one. | transition, saga, flow |
| run | `workflow.ts` | One running of a workflow's program and its `recover`, owned by the runtime; a caller of the same definition joins it, and a caller that leaves ends only its own wait. | |
| `Sink` | `event.ts` | A reader of the runtime's events the runtime is started with: its `name`, its queue's `capacity`, and `receive`, which takes one event at a time. At stop the runtime interrupts it without waiting, so delivery then is best effort. | |
| `Frond` | `frond.ts` | The namespace a consumer imports from `@frondruntime/core`; `Frond.State` is its name for `Projection`. | |

## Outcome

Base path: `packages/core/src/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `Outcome` | `outcome.ts` | How work ended, as a value: `Success` with its value, `Failure` with its error, `Defect` with what it died of, or `Interrupted` with a reason. | |
| `runEffect` | `promise.ts` | The promise face: runs an Effect to a `Promise` of its `Outcome` that never rejects; the public `Frond.runEffect`. | |
| `getOrThrow` | `outcome.ts` | Answers a `Success`'s value and throws for anything else; the public `Frond.Outcome.getOrThrow`. | |
| `all` | `outcome.ts` | Collects a tuple, an iterable, or a string-keyed record of outcomes into one: the first that is not a `Success`, in input order and key order for a record, or else a `Success` of their values in the same shape; the public `Frond.Outcome.all`. | |
| `FrondError` | `outcome.ts` | What `getOrThrow` throws: an `Error` whose `outcome` is the outcome it was handed, with a `Failure`'s error or a `Defect`'s defect as its `cause`. | |
| report, `Report` | `report.ts` | One failure or defect of an acquire, a call or a refresh, as a host sends it on: its id, code, outcome, recovery, reporting, runtime, node, work, workflow, cause chain, fingerprint, trace and time; never a key, params, input or result. The public `Frond.Report`. | problem, incident |
| `Frond.Report.from` | `report.ts` | Answers the report of a `ReadError`, an `Outcome`, a failed `State`, or what `getOrThrow` threw; `undefined` for anything no report was filed under. Needs no runtime. | `reportOf` |
| reporter, `Frond.Reporter`, `RuntimeOptions.reporters` | `report.ts`, `runtime/runtime.ts` | A `name`, a queue `capacity`, `expected`, whether it also takes `expected`-class reports, as a development tool does, and a `receive` of a report, the shape of a sink, which a runtime hands each `report`-class report once, and each `expected` one to a reporter that asks, reading its own queue in a fiber of its own as a sink does; its failure is dropped where it is read. | sink (that word is for events) |
| `outcomeOfState` | `report.ts` | The `Outcome` a failed `State` answers, filed under its report, which an adapter throws through `getOrThrow`; from `@frondruntime/core/adapter`. | |
| `nodeAt` | `runtime/nodeAt.ts` | The node class a runtime knows under a node's declared name, as `runtime.inspect` names an instance: one runtime claims each name for one class, so a tool finds the class an entry came from even when the app holds two that declare that name; from `@frondruntime/core/adapter`. | |
| `Frond.Report.toError`, `Frond.Report.tags`, `Scrub` | `report.ts` | A report exported as a standard `Error` and as flat `frond.*` string tags, each string passed last through the host's `scrub`. | |
| code | `report.ts` | A report's failure tag, `frond/failure` for a failure with none, or `frond/defect`. | |
| cause chain, `CauseEntry`, `causeChainOf` | `report.ts`, `reportCause.ts` | What each value down a failure's `.cause` was: its name, listed plain fields, message and own frame lines, never the value. | |
| fingerprint | `report.ts` | The code, the classification's group or else the node's name, and the work's kind, joined by `|`: what groups one problem across runs. | |
| `WorkKind` | `report.ts` | The kind of work a report names, the kinds the spans name: `acquire`, `call`, `live`, `close`, `workflow` or `recover`. A refresh is a call whose `call` is `refresh`, and a live body's report carries its `run`. | |
| filing, `fileFor`, `filedFor`, `fileAlso` | `report.ts` | Where a report is found: weakly, under the objects the runtime made for its occurrence, never an author's error. | |
| `Sensitive` | `sensitive.ts` | A value sealed so it prints `<redacted>`, an Effect `Redacted`: `seal` makes one, `unseal` reads it where it is used and throws once it was wiped, `wipe` clears it in place, and `isSealed` tells one from a plain value; the public `Frond.Sensitive`. | |

## Testing

Base path: `packages/core/src/testing/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `Testing.start` | `testing.ts` | Starts a runtime for one test in the caller's context: its realm throws what it reports, its stop dies with the scheduler's defects, and its events are collected. | harness |
| `Testing.replace`, `Frond.Runtime.replace` | `../replacement.ts` | Runs a fake class of the same shape in an original's place for one runtime started with it in `replace`; the fake declares no dependencies and stands in for everything under the original, and a read of the original's dependencies throws. One function under both names. | mock, override |
| `Testing.ready` | `testing.ts` | A fake made from a value: ready with what its `make` answers once per incarnation, the original's operations kept, no dependencies read and no live body run. | readySpec, stub |
| `collected` | `testing.ts` | A test runtime's events in order, as the sink it starts with has read them. | history, log |
| `reported` | `testing.ts` | A test runtime's delivered failure reports in order, as the reporter it starts with has read them. | |
| `awaitEvent` | `testing.ts` | Answers the first collected event a predicate accepts, waiting for one that has not arrived. | waitForEvent |

## React adapter

Base path: `packages/react/src/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `FrondProvider` | `provider.tsx` | Hands a runtime to the tree below it; the tree does not start or stop it. | |
| `useRuntime` | `provider.tsx` | The runtime of the nearest `FrondProvider`. | |
| `useNode` | `useNode.ts` | A node's value in a render, at its key when it has one and with the whole params or `Params.keep` after the key, or after `Key.none` for a node without one: suspends while it acquires, renders again on every commit, and throws a `Failed` or `Defect` node or a read interrupted for good for the nearest error boundary. | |
| `useNodeRead` | `useNodeRead.ts` | A node's `State` in a render, with the same key and params as `useNode`: starts the read of an `Idle` node after commit, renders again on every commit, and suspends for nothing. | |
| `useNodes` | `useNodes.ts` | Several nodes' values in one render, from a map or a list of entries, each a node class and the arguments `useNode` takes after it: starts every read before it waits on any, and answers the values under the entries' names, or in the list's order. | |
| `Preload` | `Preload.tsx` | A component that renders its children once the nodes of every layer are `Ready`; a layer is a map or a list of entries as `useNodes` takes, read only once the layers before it are `Ready`. | |
| `useHandle` | `useHandle.ts` | A node's handle in a render, at its key when it has one, for work done outside the render; starts no read and watches nothing. | |
| `handleOf` | `thrownHandle.ts` | The handle of the node whose `Failed` or `Defect` state `useNode`, `useNodes`, or `Preload` threw, looked up from the thrown error, for an error boundary's fallback to retry; `undefined` for anything else. | `getErrorRecovery`, `isRecoverableNodeError`, `resetKey`, `retryable` |
| `ThrownHandle` | `thrownHandle.ts` | What `handleOf` answers: the node's handle, typed by what every node's handle holds, `state`, `read`, `evict`, `retry`, `busy`, and `landedAt`. | |
| `usePublish` | `usePublish.ts` | A function that publishes on one channel in the provider's runtime, the same on every render, for an event handler to call. | |

## Devtools

Base path: `packages/devtools/src/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| hub | `protocol.ts` | The devtools process an attachment dials, which serves what it receives to tools; `Protocol.defaultAttachUrl` names the default one's url. | |
| `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, `ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED` | `attach.ts` | Attaches a runtime to a hub until closed: dials it, streams the runtime's events, and answers its snapshot requests, dialing again after each connection ends; and the same as an Effect that runs until interrupted. | |
| `AttachOptions`, `Attachment` | `attach.ts` | What an attachment is made with: the hub's `url`, its `name`, the `realm`, `values`, `backlogCapacity`, `reconnectDelay`, `depthLimit`, `sorus`, `actions` and `tap`; and the running attachment, with its `close`. | |
| backlog | `attach.ts` | The sliding queue an attachment's events, its Sorus writes, and its tap's reports and log lines, wait in for a connection, read from `runtime.events` once for the attachment's life. | |
| `dropped` | `protocol.ts` | How many events were lost since the event sent before, read from the gap in `seq`; for a report or a log line, how many of the tap's were lost, read from the gap in the tap's numbers. | |
| tap, `DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, `Tap`, `TapOptions` | `tap.ts` | What a runtime hands devtools at its start: a reporter and a logger whose reports and log lines the tap keeps until an attachment sends them to the hub. | |
| `LogLine` | `protocol.ts` | One log line as it crosses: its `level`, `at`, encoded `message` and `annotations`, and its `cause` written out. | |
| write log, `Written`, `WriteLine`, `WrittenSource`, `makeWriteLog`, `observeWrites` | `writes.ts`, `protocol.ts` | Each landed Sorus update of the runtime's realm sent to the hub when the app attaches with `sorus: { writes: true }`: when it landed, its name and stages, and each box, collection and atom it changed, before and after. | |
| `Place` | `protocol.ts` | One place a Sorus source stands: its path in the value of a node instance, or in the shape declared at attach. A source may have several. | |
| `encodeSources`, `EncodedSource` | `encoder.ts` | An encode that writes each Sorus source as its kind, path, value and what Sorus's `inspect` answers; and a source so written. | |
| `encode`, `Encoded`, `EncodeOptions` | `encoder.ts` | Turns any value into JSON-safe data and never throws: a `Frond.Sensitive` as `"<redacted>"`, a Sorus box as its value, and what JSON cannot hold as a tagged marker; the data it answers; and its `depthLimit` and `realm`. | |
| `Protocol` | `protocol.ts` | The wire protocol between an attachment and a hub, at `version` 2, which every `Hello` carries: JSON text frames, `Hello`, `Event`, `Reported`, `Logged`, `Written`, and `SnapshotAnswer` from the attachment, `SnapshotRequest` from the hub, with `encodeFrame`, `decodeAttachFrame` and `decodeHubFrame`. | |
| `ValuePolicy`, `valuePolicies`, `resolvePolicy`, `encodeAt` | `protocol.ts`, `policy.ts` | How much of the app's values crosses, `full` the only policy so far; the app's ceiling, sent in `Hello`; the clamp of a hub's request to it; and the encode at a policy. | |
| `SorusRequest`, `SorusAnswer` | `protocol.ts` | A hub's request for the app's declared Sorus state now, and its answer: `read.snapshot` of the shape given at attach as `sorus: { shape }`, encoded. | |
| `Action`, `ActionRequest`, `ActionAnswer`, `ActionOutcome`, `Refusal` | `protocol.ts` | What a hub asks an attached runtime to do: `Evict`, `Retry`, `Invalidate`, `Refresh` or `Call` on one instance, named by its node's name and its key text as `runtime.inspect` lists it, `OpenNode` of an instance at a key, or `RunWorkflow`; and how it ended, `Done`, `Success`, `Failure` or `Refused` with why. | |
| `makeActions`, `AnyNodeClass` | `actions.ts` | Runs an action through the instance's handle: the entry found in `runtime.inspect` by node name and key text, its class through `nodeAt`, and its handle by that class and its key, over the node classes the app offered at attach; opens an offered class at a key, and runs an offered workflow. | |
| `AttachMessage`, `HubMessage` | `protocol.ts` | What the attachment sends the hub, and what the hub sends the attachment. | |

## Hub

Base path: `packages/hub/src/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `start`, `StartOptions`, `Started` | `server.ts` | Starts the owner side of a hub on 127.0.0.1 in the caller's scope, with its `port`, `ringSize`, `answerTimeout` and `observe`; and the urls it answers once it listens: `port`, `attachUrl` and `readUrl`. | |
| `PortTaken` | `server.ts` | Why `start` could not bind: another program, or another hub, already listens on the port. | |
| owner, follower, replay | `main.ts` | The three roles of a `frond-hub` process: the first on a port binds it and holds the hub; a later one binds nothing and reads the owner's read routes; a replay, started with `--replay`, binds nothing and serves a recording. | |
| read routes | `server.ts` | The owner's loopback JSON routes under `/read`, one per read and `/read/hub` for its identity, that a follower reads. | |
| `Hub`, `makeHub` | `hub.ts` | The hub's state: one entry per runtime that said `Hello`, with its log and its connection while it has one, and the reads the tools answer from. | |
| `apply` | `hub.ts` | The one step that changes the hub's state, by one frame received or one connection's close: a live connection observes each and applies it right after, and a replay applies a recording's lines in order. | |
| log, `LogRecord`, `index` | `hub.ts` | A runtime's records in the hub, in the order they arrived: its events, failure reports, log lines and Sorus writes, each numbered by the hub with its `index`. | |
| `Observed`, observer | `hub.ts` | One frame received or sent, as its text, or a connection's close, each with the connection's number and `at`; and what `StartOptions.observe` hands them to, the seam the recorder hooks into. | |
| recording, `recorder`, `RecordingUnreadable` | `recording.ts` | The file `--record` has the owner write, a header line and then one `Observed` per line; what writes it; and why a replay refused one. In the hub only: a stage recipe's replay is another concept. | |
| attachment name | `hub.ts` | The name a runtime is known by in the hub, which every tool takes as `runtime`: its `Hello` name, with `-2`, `-3` and so on when another live connection holds that name. Never called its id: the runtime id is `runtime.id`, which `list_runtimes` shows as `runtimeId`. | hub runtime id |
| `Ring`, `makeRing` | `ring.ts` | The newest records of one runtime's log, up to the ring size, with a count of those lost, read whole as often as a reader likes. | |
| `fill` | `ring.ts` | How many records a ring holds now. | |
| `RuntimeNotFound`, `RuntimeDetached`, `AnswerTimedOut`, `NodeNotFound` | `hub.ts` | Why a tool could not answer: no runtime of that id, the runtime not connected now, an attached runtime that did not answer in time, and no instance of that node and key text. | |
| `read_sorus_snapshot`, `SorusNotDeclared` | `tools.ts`, `hub.ts` | The read of an app's declared Sorus state at this moment, and why it could not answer: the app declared no shape. | |
| write tools, `ActionRefused`, `Acted` | `tools.ts`, `hub.ts` | `evict`, `retry`, `invalidate`, `refresh` and `call_operation`, which act through the handle of an instance named by `node` and `keyText`, `open_node`, which opens an instance of an offered class at a key, and `run_workflow`, which runs an offered workflow; each answers the outcome with `afterIndex`; why the app did not act; and what `Hub.act` answers. | |
| `HubTools` | `tools.ts` | The hub's eight read-only MCP tools and seven write tools: `list_runtimes`, `read_state`, `read_node`, `read_events`, which filters by `tag` and `node`, `read_timeline`, one instance's events, named by `node` and `keyText`, by incarnation or job, `read_sorus_snapshot`, `list_actions`, what the app offered at attach, and `search_log`, the whole log searched by kind, node, incarnation, code, level and text; and the write tools. | |
| `HubReads`, `localReads` | `reads.ts` | The seven reads the tools answer from and `act`, one interface with two implementations; and the owner's, over the hub it holds. | |
| `follow` | `follower.ts` | A follower's `HubReads`, answered by the owner's read routes after a check, at start, that the port holds a hub of this version. | |
| `HubUnreachable`, `HubAnswerUnreadable` | `reads.ts` | Why a follower could not read: its owner did not answer, or the program on the port is not a hub of this version. | |
| `mcpServer` | `tools.ts` | The MCP server over the `Stdio` service, its tools answering from a `HubReads`. | |

## Interruption

Base path: `packages/core/src/interruption/`.

| Name | Defined in | Means | Rejected |
| --- | --- | --- | --- |
| `InterruptReason` | `interruptReason.ts` | Why work ended with nothing to show, the one union the kernel and the public surface both name: `Evicted`, `AcquireInterrupted`, `Superseded`, `Aborted`, `Rejected`, or `Stopped`. | |

## Words with one meaning

A tag means the same thing in every union it appears in.

| Tag | Unions | Means |
| --- | --- | --- |
| `Evicted` | `InterruptReason` | The incarnation was ended by an evict. |
| `Committed` | kernel `Order` | An acquire's value was committed. |
| `Stopped` | `InterruptReason` | The runtime stopped. |
| `Ready` | kernel `Phase`, `Projection` | The node holds a committed value. |
| `Failed` | kernel `Phase`, `Fault`, `Projection`, `ReadError`, `RefreshState` | The work ended with a failure it declared. |
| `Rejected` | `InterruptReason`, kernel `CallerAnswer` | Admission turned the call away. |
| `Success` | kernel `Exit`, `Outcome` | The work ended with a value. |
| `Failure` | kernel `Exit`, kernel `WaiterAnswer`, kernel `CallerAnswer`, `Outcome` | The work ended with its typed error. |
| `Defect` | `Fault`, `Projection`, `ReadError`, `RefreshState`, `Outcome` | The work died of something it did not declare. |
| `Interrupted` | kernel `Exit`, kernel `WaiterAnswer`, kernel `CallerAnswer`, `ReadError`, `Outcome` | The work ended with nothing to show. |

## Sorus words

Frond 1.0 is built on Sorus, which has its own vocabulary (`../sorus/AGENTS.md`). Three of its
names meet Frond names, and which word wins in Frond's code and prose is the owner's call:

- `update`: Sorus's `Realm.update(realm, (read, write) => …)` writes boxes; the earlier Frond build's
  `ctx.update` queued a recipe over a node's result.
- atom: rejected above as a name for `Cell`; Sorus exports `Atom` as one of its observables.
- draft: Sorus's `write.modify` hands a recipe a `Draft`; the earlier Frond build rejected draft
  for a staged write and called the function `update` applies a recipe.
