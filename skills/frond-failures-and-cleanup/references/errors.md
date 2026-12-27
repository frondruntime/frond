# Error catalogue

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/errors.md.

Sections: What a call answers, Failure tags, Interruption reasons, Errors a call throws, Compile errors, Devtools refusals, Hub errors, See also.

Each entry names when it happens and the page that says what the app does about it. Reports, and how a tag becomes one, are on [Observability](https://frondruntime.dev/docs/tools/observability).

## What a call answers

A read, call, or refresh answers one of these on the Effect face (`ReadError`) and on the promise face (`Outcome`, from `Frond.runEffect`). A handle's `state` and `refreshState` hold the same failure tags. How each is handled: [Failures](failures.md).

| Surface | `_tag` | Besides `_tag` | When |
| --- | --- | --- | --- |
| `ReadError` | `Failed` | `failure` | The body failed with a failure it declared. |
| `ReadError` | `Defect` | `defect` | The work died. A call body interrupted from inside also answers a `Defect` holding the cause. |
| `ReadError` | `Interrupted` | `reason` | The work ended with an [interruption reason](errors.md#interruption-reasons). |
| `Outcome` | `Success` | `value` | The Effect succeeded. |
| `Outcome` | `Failure` | `error` | The Effect answered `Failed`; `error` is its `failure`. |
| `Outcome` | `Defect` | `defect` | The Effect died or answered `Defect`. |
| `Outcome` | `Interrupted` | `reason` | The Effect answered `Interrupted`, or its fiber was interrupted, which reads as `Aborted`. |
| `State` | `Failed`, `Defect` | `failure`, `defect` | The acquire failed or died, and the result stands until a retry or an evict. |
| `RefreshState` | `Failed`, `Defect` | `failure`, `defect` | The last refresh failed or died. `Settled` and `Running` carry nothing. |

Source: `packages/core/src/outcome.ts`, `promise.ts`, `runtime/answer.ts`, `refresh.ts`.

## Failure tags

Failures Frond raises itself, which `Frond.Failure.classify` can classify by tag. A failure a body declares has the tag its author gave it.

| `_tag` | Fields | When | Owner |
| --- | --- | --- | --- |
| `TimedOut` | `timeout`, an Effect duration | An acquire, refresh, or operation ran past its declared `timeout`, or a step bounded by `Frond.timeout` did. A close past its `closeTimeout` is reported as a defect holding one; no read answers it. Source: `packages/core/src/timeout.ts`. | [Failures](failures.md) |
| `DependencyFailed` | `dependency`, the failed node's name; `failure`, its failure or defect | A dependency failed or died, so the dependent's acquire could not start. A dependency that was interrupted interrupts the dependent instead. Source: `dependency.ts`, `runtime/incarnation.ts`. | [Dependencies](https://frondruntime.dev/docs/nodes/dependencies) |
| `DependencyCycle` | `path`, node names from the first repeat back to it; `message`, the path joined by arrows | Declared dependencies reach a node again. It is a defect, raised before any acquire body on the path runs. Source: `dependency.ts`, `runtime/runtime.ts`. | [Dependencies](https://frondruntime.dev/docs/nodes/dependencies) |
| `NodeConstructionFailed` | `node`, the node's name; `cause`, what the constructor threw | A node class's constructor threw, so its acquire failed. Source: `nodeBase.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes) |
| the caller's tag | `message`, the tag; `cause`, what rejected | `Frond.fromPromise(tag, run)` got a promise that rejected, or a `run` that threw: a `PromiseError`. Source: `promise.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes) |

## Interruption reasons

`reason` of an `Interrupted` answer and of the `IncarnationEnded` event. The union is `InterruptReason` in `packages/core/src/interruption/interruptReason.ts`; the paths below are under `packages/core/src`.

| `reason` | When | Owner |
| --- | --- | --- |
| `Aborted` | `Frond.runEffect`'s signal aborted. A reader or caller whose fiber is interrupted is not answered. Source: `promise.ts`. | [Operations](https://frondruntime.dev/docs/work/operations) |
| `AcquireInterrupted` | The acquire's body ended in an interruption the kernel did not perform. Source: `kernel/lane.ts`. | [Failures](failures.md) |
| `Evicted` | An evict ended the incarnation, or a call went through a view pinned to an incarnation that had ended. Source: `kernel/lane.ts`, `runtime/answer.ts`, `runtime/incarnation.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes), [Dependencies](https://frondruntime.dev/docs/nodes/dependencies) |
| `Rejected` | A call made under `reject` admission found a call of its name in flight. Source: `kernel/admission.ts`. | [Operations](https://frondruntime.dev/docs/work/operations) |
| `Stopped` | `runtime.stop` ended the work, or the read or call came after `stop` began. Source: `kernel/close.ts`, `kernel/lane.ts`, `kernel/demand.ts`, `runtime/workflows.ts`. | [Lifetime and cleanup](lifetime.md), [Workflows](https://frondruntime.dev/docs/work/workflows) |
| `Superseded` | A call under `latest` admission, or a refresh aimed at other params, took the place of a call of the same name made with other input. Source: `kernel/admission.ts`, `runtime/refreshRouting.ts`. | [Operations](https://frondruntime.dev/docs/work/operations), [Params and refresh](https://frondruntime.dev/docs/nodes/refresh) |

## Errors a call throws

Built-in errors the code throws, or dies with. Messages in `@frondruntime/core` start with `frond:`. Paths are under `packages/<package>/src`.

| Error | When | Owner |
| --- | --- | --- |
| `TypeError` | At declaration: a node name that is not a string, is empty, or holds whitespace; an operation named `refresh`; params without a `refresh`; a `meta` that is not an object; a `resultValidity` other than static without a `refresh`; an acquire, refresh, or operation with no `timeout`. Source: `core/node.ts`, `nodeMeta.ts`, `validity.ts`, `timeout.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes), [Failures](failures.md) |
| `TypeError` | `runtime.handle` was given a key that is not plain data, that holds a field that is not enumerable, that nests arrays and objects deeper than 32 levels, or whose key text is longer than 2,048 characters; any key for a node that declares none; or a class whose name another class holds in that runtime. Source: `core/runtime/runtime.ts`, `key.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes) |
| `TypeError` | The call dies: params that are not plain data, or params handed to a refresh of a node that declares none. Source: `core/runtime/takingPlain.ts`, `refreshRouting.ts`. | [Params and refresh](https://frondruntime.dev/docs/nodes/refresh), [Operations](https://frondruntime.dev/docs/work/operations) |
| `TypeError` | A node class was constructed outside its runtime. Source: `core/nodeBase.ts`. | [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes) |
| `RangeError` | A declared `timeout` or a `Frond.timeout` duration that is zero, negative, or infinite; a `staleAfter` that is not positive and finite. A declaration throws; `Frond.timeout` dies when run. Source: `core/timeout.ts`, `validity.ts`. | [Failures](failures.md), [Validity](https://frondruntime.dev/docs/work/validity) |
| `RangeError` | A `SubscribeOptions.capacity` that is not a whole number of at least 1. Source: `core/runtime/channels.ts`. | [Live work and channels](https://frondruntime.dev/docs/work/live) |
| `Error` | The call dies: a workflow started inside a run of a workflow, which would wait on itself. Source: `core/runtime/workflows.ts`. | [Workflows](https://frondruntime.dev/docs/work/workflows) |
| `Error` | The call dies before admission: `frond: <Node>.<operation> was called with an input its schema refuses`, or `frond: workflow <name> was run with an input its schema refuses`. The message never holds the input. Source: `core/runtime/request.ts`, `core/runtime/workflows.ts`. | [Operations](https://frondruntime.dev/docs/work/operations), [Workflows](https://frondruntime.dev/docs/work/workflows) |
| `FrondError` | `Frond.Outcome.getOrThrow` got an outcome that is not `Success`. `outcome` carries it; `cause` carries the failure or defect. Source: `core/outcome.ts`. | [Failures](failures.md) |
| `Error` | `Frond.Sensitive.unseal` read a value after `wipe`. Source: `core/sensitive.ts`. | [Observability](https://frondruntime.dev/docs/tools/observability) |
| `TypeError` | `Frond.Runtime.replace`, or `Testing.replace`, got a fake that declares dependencies. `Testing.start` and `Frond.Runtime.start` die when one node is replaced twice, and `Testing.settle` when its runtime was not made by `Testing.start`. Source: `core/replacement.ts`, `core/testing/testing.ts`, `core/runtime/runtime.ts` (a node replaced twice). | [Testing](https://frondruntime.dev/docs/tools/testing) |
| `TypeError` | A dependency of a replaced node was read, or its `dependencies` listed or copied: `frond: <Original> was replaced by <Fake>; a fake has no dependencies, so <name> cannot be read`, or `so they cannot be listed`, where `<Fake>` is `a ready fake` for `Testing.ready`. It is thrown where the read is, so a body that reads it dies with it, and a constructor that does fails with `NodeConstructionFailed`. Source: `core/replacement.ts`. | [Testing](https://frondruntime.dev/docs/tools/testing) |
| `Error` | The writing fiber dies, and the runtime reports it: `frond: Journal.update into a stage of the operation "<name>" after its section ended; join a fiber the section forks before Journal.stage's section returns`. A fiber a section forked wrote, or said `Journal.invalidate` or `confirm`, after the section returned. Source: `core/runtime/journal.ts`. | [Operations](https://frondruntime.dev/docs/work/operations) |
| `Error` | The section dies: `frond: a stage inside another takes no optimistic option; it shows through the stage it is in`. Source: `core/runtime/journal.ts`. | [Optimistic operations](https://frondruntime.dev/docs/work/optimistic) |
| `AggregateError` | A test runtime's `stop` dies after its scheduler reported defects. Source: `core/testing/testing.ts`. | [Testing](https://frondruntime.dev/docs/tools/testing) |
| `TypeError`, `Error` | `useNodes` got other names than on its first render; `useRuntime` ran with no `FrondProvider` above it. Source: `react/useNodes.ts`, `provider.tsx`. | [React](https://frondruntime.dev/docs/react/react) |
| `RangeError` | An attachment option out of range: `backlogCapacity`, `depthLimit`, `reconnectDelay`, or a tap's `capacity`. Source: `devtools/attach.ts`, `tap.ts`. | [Devtools](https://frondruntime.dev/docs/tools/devtools) |
| `RangeError` | A hub start option out of range: `port`, `ringSize`, `answerTimeout`; or an unknown flag to the hub command. Source: `hub/server.ts`, `main.ts`. | [Devtools](https://frondruntime.dev/docs/tools/devtools) |

## Compile errors

| Error | When | Fix |
| --- | --- | --- |
| `Cannot find name 'stage'.`, with a guess such as `Did you mean 'Storage'?` | An operation body calls `Frond.Journal.update(stage, recipe)` outside a `Frond.Journal.stage` section, so no `stage` is in scope. An operation's `context` has no `update`. | Wrap the write, and the server call whose result it records, in `yield* Frond.Journal.stage((stage) => Frond.Journal.update(stage, recipe))`. [Operations](https://frondruntime.dev/docs/work/operations) |
| `Property 'update' does not exist on type 'OperationContext<…>'.` | Code written for an earlier beta calls `context.update` in an operation. | The same: write through `Frond.Journal.stage` and `Frond.Journal.update`. |

## Devtools refusals

An attachment answers an action with `Done`, `Success`, `Failure`, or `Refused`. A `Failure` carries the encoded `error` and the id of its report in `report`, or `null` when none was filed. A `Refused` carries `message` and a `reason` of type `Protocol.Refusal`. Source: `packages/devtools/src/actions.ts`, `protocol.ts`. See [Devtools](https://frondruntime.dev/docs/tools/devtools).

| `reason` | When |
| --- | --- |
| `ActionsOff` | The app offered no node classes at attach. |
| `InstanceNotFound` | The runtime has no instance of that node and key text. |
| `NodeNotOffered` | The app did not offer the instance's node class. |
| `OperationNotFound` | The handle has no operation of that name. |
| `NoRefresh` | The node declares no refresh. |
| `StaticValidity` | The node's validity is static, so it cannot be marked stale. |

## Hub errors

Exported from `@frondruntime/hub`, each a tagged error. Source: `packages/hub/src/hub.ts`, `reads.ts`, `server.ts`. See [Devtools](https://frondruntime.dev/docs/tools/devtools).

| `_tag` | Fields | When |
| --- | --- | --- |
| `ActionRefused` | `reason`, `message` | The attached app refused an action with a [refusal](errors.md#devtools-refusals) reason, or the hub did with `RuntimeReplaced`: another runtime, attached now, took the attachment name since the action's `runtimeId`. With no runtime attached under the name, a stale `runtimeId` answers `RuntimeDetached`. |
| `AnswerTimedOut` | `message` | An attached runtime did not answer a request within `answerTimeout`. An unanswered action may still be running. |
| `HubAnswerUnreadable` | `message` | The program on the follower's port is not a hub of this protocol version. |
| `HubUnreachable` | `message` | The hub a follower reads from did not answer. |
| `NodeNotFound` | `message` | The runtime's snapshot has no instance of that node and key text. |
| `PortTaken` | `port` | Another listener holds the hub's port. |
| `RuntimeDetached` | `message` | A runtime of that name said hello, and has no open connection now; in a replay, every runtime. |
| `RuntimeNotFound` | `message` | The hub never heard from a runtime of that name. |
| `SorusNotDeclared` | `message` | The app declared no Sorus state or realm at attach. |

Hub `start` can also fail with Effect's `ServeError`.

## See also

- [Failures](failures.md): recovery, retry, and timeouts per tag
- [Observability](https://frondruntime.dev/docs/tools/observability): the report a failure files
- [Vocabulary](vocabulary.md): every public term
