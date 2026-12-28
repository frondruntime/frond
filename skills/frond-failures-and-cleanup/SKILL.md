---
name: frond-failures-and-cleanup
description: "Use when Frond work fails, hangs, or must close: Outcome and ReadError tags, failures with recovery and report, handle.retry, Frond.timeout and TimedOut, interruption reasons, the error catalogue, and what closes with an incarnation or runtime.stop. For React error boundaries use frond-react."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond failures, timeouts, and cleanup

Handles what goes wrong and what must end: a failure as a typed value, retries, timeouts, every tag and reason, and the scopes that close what work opened.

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
   `Frond.Runtime.start`; any other service, a `Context.Service` included,
   fails to compile: declare it as a `Context.Reference`. Its default,
   shared by every runtime in the process, holds no state: a stateless
   production value or a throw naming it.

2. **Every acquire, refresh, and operation names its own `timeout`.** A
   positive finite duration or `"unbounded"`; none is inherited, and a
   missing one does not compile. A live body and a workflow name none:
   bound a step with `Frond.timeout(effect, duration)`, never
   `Effect.timeout`, which fails with no `TimedOut`. The runtime names a
   `closeTimeout` the same way, and an acquire's options may name its own
   in its place.

3. **An operation writes in `Frond.Journal.stage((stage) => section)`,
   through `Frond.Journal.update(stage, recipe)`.** The stage lands as its
   section succeeds and stays; a section that fails or is interrupted
   lands none of it. One stage per server change. A refresh writes with
   `context.update`. Keep a recipe a function of its `read`: it runs again.

## Rules

11. **A failure is a typed value, and a failed acquire stands.**
    - Reads, calls, and dependent acquires answer the same failure and
      start no attempt until `handle.retry` or an evict. Retry the
      dependent that failed with `DependencyFailed`: the retry goes to its
      deepest failed dependencies.
    - Retry transient failures inside the acquire with `Effect.retry`; the
      acquire's timeout bounds all attempts. Put `Frond.Failure.classify`
      outside a retry or a catch that fails again, or it loses its label.
    - An app's error extends `Frond.Failure.Tagged`, whose class names
      its `recovery` and `report`. A defect always reports.

12. **What an acquire opens closes with its incarnation.**
    - A resource added to the acquire's scope closes on an evict or
      `runtime.stop`. Release one opened outside that scope by hand.
    - A live body's scope closes before the acquire's, so live work never
      outlives what the acquire opened.
    - An operation or refresh body's scope closes as the body ends, before
      the caller is answered. A resource that must outlast a call belongs
      in the acquire.
    - A read of a node the runtime stops, and a read after `stop` begins,
      answer `Interrupted` with `Stopped`.
    - A close that runs past its `closeTimeout` is reported as a defect
      with `TimedOut`, and counts as closed: its dependencies, readers, and
      `stop` go on, while its cleanup goes on in the background unawaited.
      Keep finalizers short, and give a slow one its own `closeTimeout`.

### When it throws

A read, call, or refresh answers an `Outcome` through `Frond.runEffect`, and
fails with a `ReadError` on the Effect face: `Failed` with the declared
`failure`, `Defect` with what it died of, or `Interrupted` with a reason.
<https://frondruntime.dev/docs/reference/errors> lists every tag and reason.

- `Interrupted` with `Evicted`, `Stopped`, `Superseded`, or `Rejected`: the
  incarnation ended, the runtime stopped, a `latest` call replaced it, or
  `reject` admission refused it.
- `Failed` with `TimedOut`: a body ran past its `timeout`. Raise the
  timeout, or bound the slow step with `Frond.timeout`.
- `Failed` with `DependencyFailed`: a dependency failed; retry the
  dependent.
- `Defect` with `DependencyCycle`: a path of dependencies meets the same
  class and key again.
- `TypeError` from `runtime.handle`: a key that is not plain data.
- `Frond.Outcome.getOrThrow` throws a `FrondError` carrying the outcome.

## Examples

### Failures

`Session` ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)) fails `SignedOut` while no name is kept, a failure the app expects. The screen reads it with `useNodeRead` and shows the sign-in form, which runs the `SignIn` workflow ([Workflows](https://frondruntime.dev/docs/work/workflows)).

```tsx
import { Frond } from "@frondruntime/core";
import { useNodeRead, useRuntime } from "@frondruntime/react";
import { useState } from "react";
import { Session } from "./session";
import { SignIn } from "./workflows";

// `SignedOut` is a state of the screen, not an error: the form shows until a sign-in lands.
export function Account({ children }: { readonly children: React.ReactNode }) {
  const session = useNodeRead(Session);
  switch (session._tag) {
    case "Idle":
    case "Pending":
      return <p>Signing in</p>;
    case "Ready":
      return children;
    case "Failed":
      return session.failure._tag === "SignedOut" ? <SignInForm /> : <p>Could not sign in</p>;
    case "Defect":
      return <p>Could not sign in</p>;
  }
}

function SignInForm() {
  const runtime = useRuntime();
  const [name, setName] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void Frond.runEffect(runtime.workflow(SignIn, name));
      }}
    >
      <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      <button type="submit" disabled={name.trim() === ""}>
        Sign in
      </button>
    </form>
  );
}
```

`Outbox.send` fails with `Undelivered`, whose class classifies it.

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

// The class classifies its failure: a send may succeed later, and the app expects it.
class Undelivered extends Frond.Failure.Tagged("Undelivered")<{
  readonly roomId: string;
  readonly detail: string;
}>({ recovery: "retry", report: "expected", fields: ["roomId"] }) {}

class Outbox extends Frond.Node(
  {
    name: "Outbox",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<void>(),
  },
  {
    acquire: Frond.Acquire(function* () {}, { timeout: "5 seconds" }),
    operations: {
      send: Frond.Operation(
        function* (context) {
          return yield* Effect.fail(
            new Undelivered({ roomId: context.key.roomId, detail: "socket closed" })
          );
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [failures.md](references/failures.md) | Read when an acquire or a call can fail or hang. How a failure stands until a retry, how a failure is classified for its report, and how every body names a timeout. |
| [lifetime.md](references/lifetime.md) | Read when a node opens something that must close, or when the host starts or stops a runtime. |
| [errors.md](references/errors.md) | Look up a Frond failure tag, interruption reason, thrown error, devtools refusal, or hub error, with its cause and the page that owns it. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-nodes`: declaring a node class, its key, its acquire, its dependencies, or its params and refresh.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, or reports and events read in code.
- `frond-hub`: seeing and driving the running app through the hub while building it or in an end-to-end run.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
