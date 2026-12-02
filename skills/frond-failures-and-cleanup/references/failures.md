# Failures

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/failures/failures.md.

Sections: Example, Rules, Answers, With Effect, See also.

## Example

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

`Outbox.send` fails, and its `failures` map classifies the failure by tag.

```ts
import { Frond } from "@frondruntime/core";
import { Data, Effect } from "effect";

class Undelivered extends Data.TaggedError("Undelivered")<{
  readonly roomId: string;
  readonly detail: string;
}> {}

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
        {
          admission: "queue",
          timeout: "5 seconds",
          failures: {
            Undelivered: { recovery: "retry", report: "expected", fields: ["roomId"] },
            default: { recovery: "none", report: "report" },
          },
        }
      ),
    },
  }
) {}
```

## Rules

- A failed acquire stands. Reads, calls, and dependent acquires answer the same failure and start no attempt, so a cause that has cleared goes unnoticed until a retry or an evict.
- `handle.retry` starts a new attempt and answers once it is stepped. The next read waits for the attempt and answers its result.
- Retry the dependent when it failed with `DependencyFailed`: the retry goes to its deepest failed dependencies, and their cascade returns the dependents to `Idle`.
- Retry transient failures inside the acquire body with `Effect.retry`, as `Profile` does ([Nodes and handles](https://frondruntime.dev/docs/nodes/nodes)), so the node fails only when the retries do. The acquire's timeout bounds all attempts together.
- `failures` maps a failure tag to `recovery` and `report`; a tag with no entry takes `default`, then `unknown` with `report`. A defect always reports.
- Every acquire, refresh, and operation declares its own `timeout`: a positive finite duration or `"unbounded"`. None is inherited, and a missing one does not compile.
- A timeout counts the body's own run: an acquire's starts once its dependencies are read, a call's once the lane runs it. Past it the body is interrupted, its cleanup runs, and the work fails with `TimedOut`.

## Answers

| Call | Answers |
| --- | --- |
| `Outcome<A, E>` | How work ended: `Success`, `Failure` with a declared error, `Defect` with what it died of, or `Interrupted` with its reason. `Frond.runEffect` ([Operations](https://frondruntime.dev/docs/work/operations)) resolves to one and never rejects. |
| `ReadError<E>` | The error of a read, call, or refresh on the Effect face: `Failed` with `failure`, `Defect` with `defect`, or `Interrupted` with `reason`. |
| `Frond.Outcome.getOrThrow(outcome)` | The value of a `Success`. Any other outcome throws a `FrondError` carrying `outcome`, with the failure or defect as `cause`. |
| `Frond.Outcome.all(outcomes)` | Takes a tuple, an iterable, or a string-keyed record. Answers the first outcome that is not `Success`, or a `Success` of the values in the same shape. |
| `handle.retry` | An Effect that retries a failed node. Does nothing to a node that has not failed, or once `stop` begins. A node whose old attempt is still closing goes `Idle` for the next read. |
| `failures` | The option of `acquire`, `operation`, and `refresh`: `{ [tag]: { recovery, report, fields?, group? }, default? }`. `recovery` is `retry`, `terminal`, `none`, or `unknown`; `report` is `report`, `expected`, or `silent`. What a report keeps: [Observability](https://frondruntime.dev/docs/tools/observability). |
| `Frond.timeout(effect, duration)` | Bounds one step of a body: past `duration` it is interrupted and fails with `TimedOut`. A live body and a workflow declare no timeout and bound their steps this way. A `duration` that is not positive and finite dies with a `RangeError`. |
| `TimedOut` | A tagged failure whose `timeout` holds the declared duration. A read answers `Failed` with it, and `runEffect` a `Failure` outcome. |
| `Timeout` | A `Bound`, a finite Effect duration, or `"unbounded"`. |

## With Effect

A read, call, or refresh fails with `ReadError`, and `Effect.retry` acts on a body's declared failure. Use `Frond.timeout` in a body, not `Effect.timeout`: only `Frond.timeout` fails with `TimedOut`, which `failures` can classify. See [Operations](https://frondruntime.dev/docs/work/operations).

## See also

- [Operations](https://frondruntime.dev/docs/work/operations): what a failed call answers
- [Dependencies](https://frondruntime.dev/docs/nodes/dependencies): `DependencyFailed`
- [Observability](https://frondruntime.dev/docs/tools/observability): where a report goes
- [Errors](errors.md): every failure tag
