# Workflows

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/workflows.md.

## Example

`SignOut` is the chat app's sign-out: it clears the kept name, then evicts `Session` ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)), which closes `Transport` and every node that read either. `recover` evicts the session when the program failed before its evict landed.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Names, Session } from "./session";

const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: (runtime) =>
    Effect.gen(function* () {
      (yield* Names).clear();
      yield* runtime.handle(Session).evict;
    }),
  // The name is gone either way; end the session even when the evict did not land.
  recover: (_cause, runtime) => runtime.handle(Session).evict,
});
```

`SignIn` takes the name as its input, keeps it, and retries `Session`. A host outside Effect runs it with `Frond.runEffect` ([Operations](operations.md)).

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Names, Session } from "./session";

// The name is the run's input: two sign-ins with the same name share one run.
const SignIn = Frond.Workflow.define({
  name: "SignIn",
  program: (runtime, name: string) =>
    Effect.gen(function* () {
      (yield* Names).save(name.trim());
      yield* runtime.handle(Session).retry;
    }),
  // A refused sign-in stays on the session as its failure, so nothing is put right.
  recover: () => Effect.void,
});

const signIn = (runtime: Frond.Runtime, name: string) =>
  Frond.runEffect(runtime.workflow(SignIn, name));
```

## Handing off from an operation

An operation cannot start a workflow: its body is handed its node, the realm, and its dependencies, never the runtime. When a save must be followed by steps over other nodes, invert it: the workflow calls the operation as its first step, through a handle in `program`, and the screen runs the workflow instead of the operation. The save then lands as a step, so `recover` runs when a later step fails and can put the save right.

A save that also stands alone stays an operation, and the screen calls it directly; only the flow that needs the later steps runs the workflow. Do not chain the two from the screen, the operation and then `runtime.workflow`: a failure between them leaves the save landed with no `recover` to put it right.

## Rules

- A runtime runs one workflow at a time. A run of the same definition and an equal input joins one in flight or queued; others queue in order. Define each workflow once, at module level.
- Give a workflow an `input` schema when the hub should run it, or when the type alone does not say what a program may take. The schema types the input of `program` and `recover`, so leave their parameters unannotated. A run whose input fails the schema's type side, its checks included, dies before it joins or queues: neither `program` nor `recover` runs. A run started after `stop` began answers `Stopped`, even with an input its schema refuses. The check reads the frozen copy of the input, which leaves out a field whose value is `undefined`, so declare such a field optional (`Schema.optional`), not `Schema.UndefinedOr`.
- The runtime owns the run, so a caller that stops waiting, such as an unmounted component, leaves it running. `runtime.stop` interrupts every run without `recover`; callers answer `Interrupted` with reason `Stopped`.
- Each step lands on its own and nothing undoes it. `recover` runs after the program fails or dies, before the next run, and puts right the steps that landed. Its answer is dropped; callers get the program's failure.
- A workflow holds back only other workflows. Reads, refreshes, and node calls, those made from outside it included, run while it does, so a running sign-out workflow does not stop a `send`.
- A workflow has no timeout, and a program that never ends holds every later run. Make each step a call on a handle, whose body declares its timeout, and bound any other step with `Frond.timeout` ([Failures](https://frondruntime.dev/docs/failures/failures)).
- A program fails only with a `ReadError`, so fail with a failure of its own, `TimedOut` from `Frond.timeout` included, as `Effect.fail<Frond.ReadError<E>>({ _tag: "Failed", failure })`, typed so callers read `E`.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Workflow.define(spec)` | A `Workflow`. `spec` is a `WorkflowSpec`: a code identifier `name`, `program(runtime, input)`, and `recover(cause, runtime, input)`, all required, and an optional `input` schema. The input is the program's second parameter. |
| `runtime.workflow(definition, input?)` | An Effect answering the program's value, or its failure as a `ReadError`. Takes the input when the program does. Inputs compare as an operation's `join` compares them, and never reach events or reports. |

## See also

- [Operations](operations.md): the steps a program calls
- [Choosing the body](choosing.md): when a change is an operation instead
- [Failures](https://frondruntime.dev/docs/failures/failures): timeouts and typed failures
- [Observability](https://frondruntime.dev/docs/tools/observability): `WorkflowEnded` and its `recover` end
