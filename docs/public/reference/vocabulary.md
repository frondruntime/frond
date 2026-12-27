---
title: Vocabulary
description: Look up a public Frond term, what it means, and the page that owns it.
---

Each term has one meaning, the one on its owner page. Sorus's words keep Sorus's meaning: the
first table maps each to what it is in Frond, and [Sorus's docs](https://sorus.frondruntime.dev/docs/)
own it.

## Sorus terms in Frond

| Sorus term | In Sorus | In Frond |
| --- | --- | --- |
| realm, `Realm.make` | The container every observable belongs to. | One per host, passed to `Frond.Runtime.start`; a node makes its boxes with `context.realm`. |
| box, `Box.make`, `$name` | One value, written only inside an update. | What a result holds for state that changes; named with a leading `$`. |
| computed value, `Computed.make` | A cached value derived from what its function reads. | Also what `handle.state`, `handle.busy`, and `handle.validity.state` are. |
| `read`, `write` | The functions a place hands out to read and write observables. | The same, inside `Frond.Journal.update`, `context.update`, and `Realm.update`. |
| update, `Realm.update` | Writes that land together or not at all, synchronously. | A direct write, the author's own and outside Frond's guarantees: it runs outside the node's lane and a later failure does not take it back ([Choosing the body](../work/choosing.md)). |
| stage, `Stage.make`, `Stage.apply` | Writes held until async work succeeds, then landed in one update or dropped. | A journal stage is a Sorus stage that Frond opens and lands for an operation ([Operations](../work/operations.md)). |
| visible stage, `{ visible: true }` | A stage whose writes show before it lands, and come off if it drops. | An optimistic stage, `{ optimistic: true }` ([Optimistic operations](../work/optimistic.md)). |

## Runtime and nodes

| Term | Meaning | Owner |
| --- | --- | --- |
| `Frond` | The namespace `@frondruntime/core` exports. | [Start](../start/index.md) |
| runtime, `Frond.Runtime.start`, `RuntimeOptions` | The graph of one host: `start` makes it from a realm, a `closeTimeout`, and optional sinks, reporters and replacements, in the Effect context it started in. | [Lifetime and cleanup](../failures/lifetime.md) |
| stop, `runtime.stop` | Ends every node and answers once every close has ended or run past its limit. | [Lifetime and cleanup](../failures/lifetime.md) |
| node, node class, `Frond.Node`, `NodeClass` | A class made by `Frond.Node`. It declares a `name`, a `key`, a `result`, and an `acquire`, and optionally dependencies, params, operations, a live body, and a validity policy. | [Nodes and handles](../nodes/nodes.md) |
| instance | One node class at one key in one runtime. A node with a singleton key has one instance. | [Nodes and handles](../nodes/nodes.md) |
| key, `Frond.Key.singleton`, `Frond.Key.structure`, `PlainData` | Plain data that names an instance. Equal keys name one instance whatever the order of their fields. | [Nodes and handles](../nodes/nodes.md) |
| `Frond.Key.none` | Fills the key's place in a hook's arguments for a singleton that takes params after it. | [Nodes and handles](../nodes/nodes.md) |
| key text, `keyText` | The canonical text of an instance's key, carried on events and inspection. | [Observability](../tools/observability.md) |
| acquire, `NodeContext`, `AcquireOptions` | The Effect body that loads an incarnation's result, the context it receives, and its options: a required `timeout`, and an optional `closeTimeout`. | [Nodes and handles](../nodes/nodes.md) |
| result | The value an acquire answers. It can hold Sorus boxes. `handle.read` answers the instance, whose `result` is this value. | [Nodes and handles](../nodes/nodes.md) |
| incarnation | One run of an instance, from its acquire to the evict or stop that ends it. A new incarnation has its own result and boxes. | [Nodes and handles](../nodes/nodes.md) |
| handle, `runtime.handle`, `Frond.Handle` | The address of a node class and key. It makes no instance and keeps addressing the key across evicts. | [Nodes and handles](../nodes/nodes.md) |
| state, `handle.state`, `Frond.State` | The acquire's standing result as a Sorus computed: `Idle`, `Pending`, `Ready`, `Failed`, or `Defect`. | [Nodes and handles](../nodes/nodes.md) |
| `handle.read` | An Effect that answers the instance, starting an acquire from `Idle`, or fails with a `ReadError`. | [Nodes and handles](../nodes/nodes.md) |
| evict, `handle.evict` | Ends an instance's incarnation and those of its dependents. The next read starts a new one. | [Nodes and handles](../nodes/nodes.md) |
| `Frond.fromPromise`, `PromiseError` | An Effect over a promise, failing with a tagged `PromiseError` when the promise rejects. | [Nodes and handles](../nodes/nodes.md) |
| service, `Context.Reference` | What a node's bodies read from the host, such as a client or a store: a `Context.Reference` with a production default or one that throws, provided around `Frond.Runtime.start`. | [Nodes and handles](../nodes/nodes.md) |
| `ResultOf`, `KeyOf` | The result type and the key type of a node class. | [Nodes and handles](../nodes/nodes.md) |
| `meta`, `NodeMeta`, `Frond.metaOf` | A host's own object on a node class, the interface a host declares to type it, and the call that answers it. Frond reads nothing inside it. | [Nodes and handles](../nodes/nodes.md) |
| dependency, `dependencies`, `Frond.Dependencies`, `Frond.Dependency.on` | A node another node's acquire reads. It is declared in `Frond.Dependencies((key) => ...)`, from the dependent's key, and an undeclared one is a compile error. | [Dependencies](../nodes/dependencies.md) |
| dependency view, `DependencyView`, `DependencyViews`, `Frond.ViewOf` | One dependency as the dependent sees it: `result`, `operations`, `params`, `validity`, and `refresh` when declared. `Frond.ViewOf<typeof Node>` names the view of one node class. | [Dependencies](../nodes/dependencies.md) |
| params, `params`, `Frond.Params` | The input a node fetches with, plain data held once per instance, first read from the key through `Frond.Params((key) => ...)`. A refresh aims at a whole new object. | [Params and refresh](../nodes/refresh.md) |
| refresh, `refresh`, `handle.refresh`, `RefreshContext`, `RefreshOptions`, `RefreshCall` | Fetches again into the same instance and result, with the same params or new ones. | [Params and refresh](../nodes/refresh.md) |
| `handle.params`, `handle.refreshState`, `RefreshState` | The landed params, and the state of the refresh: `Settled`, `Running`, `Failed`, or `Defect`. | [Params and refresh](../nodes/refresh.md) |
| `Frond.Params.keep` | Passed in a hook's params position, reads the node with the params it holds. | [Params and refresh](../nodes/refresh.md) |

## Work

| Term | Meaning | Owner |
| --- | --- | --- |
| operation, `operations`, `Frond.Operation`, `OperationContext` | A node's change: an Effect body with its own `admission` and `timeout`, called through `handle.operations`. | [Operations](../work/operations.md) |
| `OperationInput`, `OperationOutput`, `OperationsOf` | The input type and output type of one operation of a node class, and the type of all its operations as a handle holds them. | [Operations](../work/operations.md) |
| call | One run of an operation. | [Operations](../work/operations.md) |
| lane | A node's queue: it runs one call or refresh at a time and holds the others. | [Operations](../work/operations.md) |
| admission, `Admission` | What a second call of the same operation does while one runs or waits: `queue`, `reject`, `join`, or `latest`. | [Operations](../work/operations.md) |
| journal, `Frond.Journal.stage`, `Frond.Journal.update`, `Stage`, `StageOptions` | How an operation body writes its node's result: a stage, opened around a section, lands its writes as the section succeeds and drops them as it fails. | [Operations](../work/operations.md) |
| optimistic stage, `optimistic` | A journal stage whose writes show while its section runs, landing or taken back as the section ends: an optimistic change. | [Optimistic operations](../work/optimistic.md) |
| `context.self` | What an operation, refresh, or live body calls, with its class as the type argument, to reach its own instance's members. | [Operations](../work/operations.md) |
| `context.update` | Writes the result's boxes from a refresh or live body. In a refresh the writes land together when it succeeds; in a live body they land at once. An operation writes through `Frond.Journal`. | [Operations](../work/operations.md) |
| `handle.operations`, `handle.busy` | The functions that call a node's operations, and a Sorus computed that is true while work is in flight on the node. | [Operations](../work/operations.md) |
| `Frond.runEffect` | Runs an Effect of a handle to a promise of its `Outcome`. The promise never rejects. | [Operations](../work/operations.md) |
| live body, `live`, `LiveContext` | A generator that runs after the acquire lands `Ready`, for a poll or a socket, and ends with the incarnation. | [Live work and channels](../work/live.md) |
| channel, `Frond.Channel.define`, `Publish`, `Subscribe` | A runtime-local line of values of one type, told apart by object, from publishers to subscribers. | [Live work and channels](../work/live.md) |
| `context.publish`, `context.subscribe`, `runtime.publish`, `runtime.subscribe`, `SubscribeOptions` | Hand a value to a channel's current subscribers, and read a channel as a `Stream`. `capacity` bounds a subscription's queue. | [Live work and channels](../work/live.md) |
| validity, `resultValidity`, `ValidityPolicy`, `ResultValidity` | Whether a held result is `Current` or `Stale`. The policy is `static`, `manual`, or `timeBound` with a `staleAfter` duration. | [Validity](../work/validity.md) |
| `handle.validity`, `ValidityState`, `ValidityCause`, `Validity` | The validity state of a handle, `Current` or `Stale`, and, when the policy is not `static`, the `invalidate` that marks a value stale. | [Validity](../work/validity.md) |
| `Frond.Journal.invalidate`, `Frond.Journal.confirm` | An operation body's validity word: it marks the value stale or current as its stage lands, or at once outside any stage. | [Validity](../work/validity.md) |
| `handle.landedAt` | When the held value last landed, in epoch milliseconds, as a Sorus computed. | [Validity](../work/validity.md) |
| revision, `handle.revision`, `context.revision` | How many times a node's value or part of it has landed, as a Sorus computed, and what it read as a body started: an operation compares them to refuse work made against an older value. | [Operations](../work/operations.md) |
| workflow, `Frond.Workflow.define`, `WorkflowSpec`, `runtime.workflow` | Work over several nodes in steps: a `name`, a `program`, and a `recover`, each handed the run's input. A runtime runs one at a time. | [Workflows](../work/workflows.md) |
| run | One execution of a workflow, which belongs to the runtime, not to its caller. | [Workflows](../work/workflows.md) |
| recover | A workflow's step that runs after its program fails or dies, to put right the steps that landed. | [Workflows](../work/workflows.md) |

## Failures and reports

| Term | Meaning | Owner |
| --- | --- | --- |
| outcome, `Outcome`, `Frond.Outcome.getOrThrow`, `Frond.Outcome.all` | How work ended, as a value: `Success`, `Failure`, `Defect`, or `Interrupted`. `getOrThrow` unwraps one, and `all` collects several. | [Failures](../failures/failures.md) |
| `ReadError` | The error of a read, call, or refresh on the Effect face: `Failed`, `Defect`, or `Interrupted`. | [Failures](../failures/failures.md) |
| failure | A typed error the body declares. A read answers it as `Failed` and an outcome as `Failure`. | [Failures](../failures/failures.md) |
| defect | An error the body did not declare: the work died of it. | [Failures](../failures/failures.md) |
| interruption reason, `InterruptReason` | Why work ended with no value: `Evicted`, `AcquireInterrupted`, `Superseded`, `Aborted`, `Rejected`, or `Stopped`. | [Error catalogue](errors.md#interruption-reasons) |
| classification, `Frond.Failure` | How a failure is reported: `recovery` (`retry`, `terminal`, `none`, `unknown`) and `report` (`report`, `expected`, `silent`), given by its error class or a wrap around a call. | [Failures](../failures/failures.md) |
| retry, `handle.retry` | Starts a new attempt of a failed node. A failed acquire stands until one. | [Failures](../failures/failures.md) |
| timeout, `Timeout`, `Bound` | The duration a body's own run may last, or `"unbounded"`. Every acquire, refresh, and operation declares its own. | [Failures](../failures/failures.md) |
| `Frond.timeout` | Bounds one step inside a body, such as a workflow's, with the same failure. | [Failures](../failures/failures.md) |
| `TimedOut` | The typed failure of work that ran past its timeout. | [Failures](../failures/failures.md) |
| `DependencyFailed`, `DependencyCycle` | The failure of a dependent whose dependency failed or died, and the defect of a dependency cycle. | [Dependencies](../nodes/dependencies.md) |
| report, `Report`, `Frond.Report.from` | One failure or defect as plain data. `from` finds the report of an answer. | [Observability](../tools/observability.md) |
| `Frond.Report.toError`, `Frond.Report.tags`, `Scrub`, `ExportOptions` | Export a report as a standard `Error` or flat string tags, with an optional `scrub` over every string. | [Observability](../tools/observability.md) |
| `CauseEntry`, `WorkKind` | One link of a report's cause chain, and the kind of work that made the report. | [Observability](../tools/observability.md) |
| reporter, `Reporter` | A reader of reports, listed in `RuntimeOptions.reporters`, with a bounded queue of its own. | [Observability](../tools/observability.md) |
| `Frond.Sensitive` | A sealed value that prints `<redacted>`: `seal`, `unseal`, `wipe`, `isSealed`. | [Observability](../tools/observability.md) |

## Events and inspection

| Term | Meaning | Owner |
| --- | --- | --- |
| event, `RuntimeEvent`, `runtime.events` | An entry of a runtime's work trace, stamped with `seq` and `at`. `runtime.events` is a `Stream` of them. | [Observability](../tools/observability.md) |
| `WorkEnd`, `RecoverEnd` | How a unit of work's fiber exited, and how a workflow's `recover` ended. | [Observability](../tools/observability.md) |
| sink, `Sink` | A reader of events, listed in `RuntimeOptions.sinks`, with a bounded queue of its own. | [Observability](../tools/observability.md) |
| `runtime.inspect`, `Inspected`, `Inspection` | A synchronous read of every live instance with its state, params, validity, and dependencies. | [Observability](../tools/observability.md) |
| `runtime.id` | The runtime's id, on every report and span. | [Observability](../tools/observability.md) |

## React

| Term | Meaning | Owner |
| --- | --- | --- |
| `FrondProvider`, `useRuntime` | Hands the host's runtime to a tree, and reads the nearest one. | [React](../react/react.md) |
| `useNode`, `useNodes`, `useNodeRead` | Read one node's instance, several nodes' instances from a map or a list, or one node's `Frond.State` without suspending. | [React](../react/react.md) |
| `useHandle`, `usePublish` | Return a node's handle, and a function that publishes on a channel. | [React](../react/react.md) |
| `Preload` | Reads layers of nodes in order, then renders its children. | [React](../react/react.md) |
| `handleOf`, `ThrownHandle` | Find the handle of the node a hook threw for, so an error boundary can retry it. | [React](../react/react.md) |
| `failureOf` | Read why a node a hook threw for failed, so an error boundary can show it. | [React](../react/react.md) |

## Testing

| Term | Meaning | Owner |
| --- | --- | --- |
| test runtime, `Testing.start`, `TestRuntime`, `TestingOptions` | A runtime for one test that collects its events and reports. | [Testing](../tools/testing.md) |
| fake | A node class that stands in for an original. `Testing.replace` runs one of the original's shape, and `Testing.ready` makes one ready with a value. | [Testing](../tools/testing.md) |
| `Testing.replace`, `Testing.ready`, `Replacement`, `ReadyContext` | Declare a fake, and the context a ready fake's `make` receives. `Frond.Runtime.replace` is `Testing.replace` from the main entry. | [Testing](../tools/testing.md) |
| `Testing.settle` | Answers when no job waits and every acquire, call, close, and workflow run has ended. | [Testing](../tools/testing.md) |
| `runtime.collected`, `runtime.reported`, `runtime.awaitEvent` | The events and reports a test runtime collected, and a wait for one event. | [Testing](../tools/testing.md) |

## Devtools

| Term | Meaning | Owner |
| --- | --- | --- |
| attachment, `Attachment`, `AttachOptions`, `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED`, `ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED` | A runtime's connection to a local hub, made by the promise form or the Effect form. | [Devtools](../tools/devtools.md) |
| hub, `frond-hub`, `HubTools`, `mcpServer` | The process that receives attachments and serves an agent's MCP tools to read state and act. | [Devtools](../tools/devtools.md) |
| tap, `Tap`, `TapOptions`, `DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED` | A reporter and a logger that buffer reports and log lines for an attachment, made before the runtime. | [Devtools](../tools/devtools.md) |
| action, `Protocol.Action`, `AnyNodeClass` | A hub request to evict, retry, invalidate, refresh, or call an operation on one instance. It runs only for a node class offered in `actions.nodes`. This is the one use of "action". | [Devtools](../tools/devtools.md) |
| `Protocol`, `encode`, `Encoded` | The wire types, with the default hub URL, and the function that encodes a value as JSON-safe data. | [Devtools](../tools/devtools.md) |
| `start`, `follow`, `StartOptions`, `Started`, `HubReads`, `Observed`, `Acted` | The hub's entry points and their option and answer types. | [Devtools](../tools/devtools.md) |
| Devtools refusal | Why an attachment declined an action, such as `ActionsOff` or `NodeNotOffered`. | [Error catalogue](errors.md#devtools-refusals) |
| hub error | A hub failure such as `PortTaken`, `RuntimeNotFound`, or `AnswerTimedOut`. | [Error catalogue](errors.md#hub-errors) |
| agent skill | A skill the `skills` command installs so an agent writes Frond code. | [Agent skills](../start/skills.md) |

## States and tags

A tag keeps its meaning on every type that carries it.

| Tag | Meaning | Owner |
| --- | --- | --- |
| `Idle`, `Pending`, `Ready` | The node holds no value and is not acquiring, is acquiring, or holds a committed value. | [Nodes and handles](../nodes/nodes.md) |
| `Failed`, `Defect` | The acquire or a refresh ended with a declared failure, or died. | [Failures](../failures/failures.md) |
| `Settled`, `Running` | No refresh is in flight, or one is. | [Params and refresh](../nodes/refresh.md) |
| `Current`, `Stale` | The held value is current, or marked stale. | [Validity](../work/validity.md) |
| `Success`, `Failure`, `Interrupted` | An outcome that has a value, a declared failure, or an interruption reason. | [Failures](../failures/failures.md) |
| `queue`, `reject`, `join`, `latest` | The four admissions. | [Operations](../work/operations.md) |

## Rejected terms

Each word below is not used for the concept beside it. Use the word in the second column.

| Not | Use | Owner |
| --- | --- | --- |
| action, mutation, command | operation | [Operations](../work/operations.md) |
| subscription, for a live body | live body | [Live work and channels](../work/live.md) |
| args | params or key | [Nodes and handles](../nodes/nodes.md) |
| mock, stub | fake | [Testing](../tools/testing.md) |
| harness | test runtime | [Testing](../tools/testing.md) |
| status, read state | state | [Nodes and handles](../nodes/nodes.md) |
| freshness, staleness | validity | [Validity](../work/validity.md) |
| `ctx`, for a body's argument | `context` | [Operations](../work/operations.md) |

## See also

- [Start](../start/index.md): install and the first node
- [Why Frond](../start/why.md): what each design choice buys and costs
- [Error catalogue](errors.md): every failure tag and interruption reason
