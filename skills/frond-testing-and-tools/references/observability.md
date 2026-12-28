# Observability

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/tools/observability.md.

## Example

A runtime hands its work to readers started with it: a `Sink` receives each event, and a `Reporter` each report of a failure or defect. `startObserved` starts a runtime with one of each and sends every report to a tracker as a standard `Error` and flat tags.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

export interface Tracker {
  readonly capture: (error: Error, tags: Readonly<Record<string, string>>) => void;
}

const scrub: Frond.Scrub = (text) => text.replaceAll(/\/users\/\w+/g, "/users/[id]");

export function startObserved(realm: Frond.RuntimeOptions["realm"], tracker: Tracker) {
  const sink: Frond.Sink = {
    name: "work-trace",
    receive: (event) => Effect.sync(() => console.info(event.seq, event._tag)),
  };
  const reporter: Frond.Reporter = {
    name: "tracker",
    receive: (report) =>
      Effect.sync(() =>
        tracker.capture(
          Frond.Report.toError(report, { scrub }),
          Frond.Report.tags(report, { scrub })
        )
      ),
  };
  return Frond.Runtime.start({
    realm,
    sinks: [sink],
    reporters: [reporter],
    closeTimeout: "5 seconds",
  });
}
```

`explainProfile` reads `Profile` ([Nodes and handles](https://frondruntime.dev/docs/nodes/nodes)), then finds its report and its entry in the inspection.

```ts
import { Frond } from "@frondruntime/core";
import { Profile } from "./nodes";

export async function explainProfile(runtime: Frond.Runtime, userId: string) {
  const outcome = await Frond.runEffect(runtime.handle(Profile, { userId }).read);
  const report = Frond.Report.from(outcome);
  const entry = runtime.inspect().find((inspected) => inspected.node === "Profile");
  return { runtime: runtime.id, reportId: report?.id, state: entry?.state };
}
```

## Rules

- Events carry ids, declared names, and the key's text as `keyText`, never params, input, results, or messages; spans carry no key, and a span of work that succeeds ends with no value, so a tracer never holds a node or a body's result. A failed span keeps its cause, which holds whatever the app put in its error. A key cannot hold a `Frond.Sensitive`, so key a node by an opaque id, never a secret or personal data.
- Keep a sealed value out of a `read.snapshot` shape, or hold it in a `Box.schema` box over `Schema.Redacted`: JSON writes `"<redacted>"`, and `write.restore` puts that string in a plain box.
- `wipe` notifies no watcher or component, so on sign-out evict the node or write its box: after `wipe` alone, a reader holds a value whose `unseal` throws.
- A sink and a reporter each read a queue of their own, 1024 by default; `capacity` sets it. A full queue drops its oldest, and a gap in `seq` shows the loss.
- A `receive` that fails, dies, or throws loses that event only. `stop` interrupts readers without waiting, so buffered events are lost: hand each to a buffer the app owns, and flush it after `stop` returns.
- A reporter receives `report`-class reports only, so a tracker never sees a failure the app handles; `expected: true` adds `expected` ones. A `silent` failure builds none. A body or a workflow that dies with a call's `silent` or `expected` failure, as `Effect.orDie` makes, crashed, so that death has a `frond/defect` report of its own. Classes: [Failures](https://frondruntime.dev/docs/failures/failures).
- A report's messages and listed `fields` come from the app's own errors and can quote input or params, a defect's message included, so a report is not safe to send as it is. Pass `scrub`, which runs last over every string `toError` and `tags` answer.
- A defect's message, cause and stack reach five outlets: the reports, the failed span, the `Effect.logError` line, devtools, and the caller's `Defect` outcome. A body that may throw text the app never sealed, such as an exception raised while decoding a password, declares `defects: "opaque"` in its options (`Frond.Acquire`, `Frond.Refresh`, `Frond.Operation`, or `Frond.Live`'s second argument). A defect that ends it is replaced, before any outlet sees it, by one error naming the node and the body, such as `Vault.acquire crashed`, with no message, cause or stack from the original. That covers a defect of a finalizer the body added and a journal recipe's throw, including the copy the realm's `onError` receives. Its report is still filed with its node, body and span, and typed failures pass as they are. A defect the body forwards from a call it made, or a call's `report`-class failure it dies with by `Effect.orDie`, is the called node's, already reported under that node as it declared.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Sink` | `{ name, capacity?, receive }`, listed in `RuntimeOptions.sinks`. Reads every event from the runtime's first, one at a time, in order, in a fiber of its own. |
| `RuntimeEvent` | A union stamped with `seq` (1, 2, ... per runtime) and `at` (epoch milliseconds, runtime clock). A node's events also carry `node`, `keyText`, and `incarnation`: `AcquireStarted`, `AcquireEnded`, `CloseStarted`, `CloseEnded` (with `job`), `CallStarted`, `CallEnded` (with `job` and `call`, an operation's name or `refresh`), `LiveStarted`, `LiveEnded` (with `run`), `ValidityChanged` (`validity`, `by`), and `IncarnationEnded` (`reason`). `WorkflowStarted` and `WorkflowEnded` carry `workflow` and `run`. Each end carries `end`, and `WorkflowEnded` also `recover`. The `ValidityChanged` an operation's word makes comes before its `CallEnded`. Incarnation and job numbers are unique in a runtime and rise, though not by one; join across evicts on `node` and `keyText`. |
| `WorkEnd`, `RecoverEnd` | `WorkEnd` is how the work's fiber exited: `Success`, `Failure`, `Defect`, or `Interrupted`. Work a close gave up on at its time limit ends `Interrupted` then, and a defect its cleanup dies with later is reported. It can arrive before the state change. `RecoverEnd` is `NotRun` or a `WorkEnd`. |
| `runtime.events` | A `Stream` of events from the moment it runs until `stop` closes every node. A run started mid-work can see an end without its start. |
| `runtime.inspect()` | An `Inspection`: one `Inspected` per instance not at rest, in the order each last left rest, with `node`, `keyText`, `key`, `state`, `params`, `validity`, `busy`, `landedAt`, `revision`, and `dependencies`, the app's values as they are, so it stays inside the process. Synchronous; empty once `stop` begins. |
| `runtime.id` | `runtime_<n>_<6 hex>`. On every report and, as `frond.runtime.id`, on every span, which open when the runtime starts in a context with the app's tracer. Node, incarnation, and job tie the three. |
| `Frond.Reporter` | `{ name, capacity?, expected?, receive }`, listed in `RuntimeOptions.reporters`. Reads reports from the runtime's start, as a sink reads events. |
| `Report` | One failure or defect as plain data: `id`, `code`, `recovery`, `node` or `workflow`, `work` (a `WorkKind`), `cause` (a chain of `CauseEntry`), `truncated`, `fingerprint`, `at`. `code` is the failure's tag, `frond/failure` for one with none, or `frond/defect`. `truncated` is `true` when the chain was cut at a cycle, at its cap, or at a value that threw when read. `trace` holds the span ids when the work ran in a span. |
| `CauseEntry` | `name` (the `_tag`, else the `Error` name, else the string `"NonError"`), `fields` (the listed fields holding a string, number, boolean, or `null`), `message`, and `frames`. A field named like a credential (matching `authorization`, `cookie`, `password`, `secret`, or `token`) is dropped even when listed. |
| `Frond.Report.from(answer)` | The report of a `ReadError`, an `Outcome`, a failed `State`, or what `getOrThrow` threw. Every reader and caller answered for one failure, and a dependent failed with `DependencyFailed` by it, finds the same report. `undefined` for a success, an interruption, a silent failure, a value no runtime answered, or the app's own error taken out of an answer. |
| `Frond.Report.toError(report, options?)` | An `Error` named for the head cause, its message the code, the listed field values, the head error's own message, and the node's name. Deeper causes nest through `cause`. |
| `Frond.Report.tags(report, options?)` | Flat string tags (`frond.code`, `frond.fingerprint`, `frond.node`, ...), never a field value or message. |
| `Scrub`, `ExportOptions` | `Scrub` is `(text) => string`; `ExportOptions` is `{ scrub? }`. |
| `Frond.Sensitive` | `seal(value)` answers a value that prints `<redacted>`, `unseal` reads it, `wipe` makes each later `unseal` throw, `isSealed` tests one. A sealed value is never a report field. A form redacts nothing, so a secret field decodes through Effect's `Schema.RedactedFromValue`. |

## With Effect

`receive` answers an Effect, and `runtime.events` is an Effect `Stream`. Spans use the `Tracer` of the context the runtime starts in. A defect no call answers, such as a live body's, a finalizer's, or a throwing Sorus watcher's, is also logged with `Effect.logError` through that context's loggers, annotated with `frond.runtime.id` and the node. A line that a body logs, in an acquire, a call, a live run, or a workflow's program or recover, carries the ids of its work as log annotations, with or without a tracer: `frond.runtime.id`, `frond.node`, `frond.incarnation`, and `frond.job`, `frond.call` or `frond.live.run` for a node's work, and `frond.workflow` and `frond.workflow.run` for a workflow's. A finalizer keeps the context it was added in, as Effect's do, so a line it logs as the node closes carries the ids of the acquire that added it. The key is never one of them.

## See also

- [Failures](https://frondruntime.dev/docs/failures/failures): how a tag becomes a report class
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): what `stop` waits for
- [Testing](testing.md): the test runtime and its clock
- [Devtools](devtools.md): a ready-made reporter for development
