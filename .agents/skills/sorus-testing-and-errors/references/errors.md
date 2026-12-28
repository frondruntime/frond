# Errors and debugging

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/guides/errors.md.

## Example

`Source.inspect` reports what a value read and why it last recomputed.

```ts
import { Realm, Source } from "@frondruntime/sorus";
import { app } from "./realm.ts";
import { $canSend, typeText } from "./state.ts";

const inspectCanSend = () => {
  const stop = Realm.watch(
    app,
    (read) => read($canSend),
    () => undefined,
  );
  typeText("hi");
  const inspected = Source.inspect($canSend);
  // { id: 7, name: "canSend", realm: "app", dependencies: ["composer", "connection"],
  //   dependencyIds: [3, 5], observers: 1, lastReason: "composer changed", stages: [] }
  // dependencyIds[0] === Source.inspect($composer).id
  stop();
  return inspected;
};
```

Every error Sorus throws is a `SorusError`, told apart by its `_tag`.

```ts
import { isSorusError } from "@frondruntime/sorus";

// What the chat's error reporter files an error under.
const kindOf = (error: unknown): string => {
  // A misuse, a bug in the caller: its code names which.
  if (isSorusError(error, "SorusUsageError")) return error.code;
  // A condition code handles, such as "StageConflictError".
  if (isSorusError(error)) return error._tag;
  return "other";
};
```

## Rules

- An error with a caller throws to it, and an update that throws is undone:
  every check runs in every build, since Sorus has no development mode.
- An error with no caller goes to `onError` ([Realms](https://sorus.frondruntime.dev/docs/state/realms.md)): a
  watch effect's, an autorun's after its first run, a hook's, a `Realm.onUpdate`
  listener's. The write has landed; the first run of a watch or autorun throws
  to the caller.
- Name what gets debugged with `{ name }` on a box or a computed value: a
  named computed value keeps why it last recomputed, and its errors name it.
- Follow a computed value to what it read by id: `dependencyIds[i]` is the
  `Source.inspect(x).id` of `dependencies[i]`. An id is the same for the
  value's life and never given to another value of the same copy of `sorus`, in any realm. `Source.inspect`
  hands out ids, never the observables, so a tool cannot write a package's
  private box; an id that matches no value the tool holds is such a box.
- Match an error by `isSorusError`, never by `instanceof`, which fails across
  two copies of Sorus, or by message text, which changes with the API.

## Answers

| Call | Answers |
| --- | --- |
| `Source.inspect($x)` | `{ id, name, realm, dependencies, dependencyIds, observers, lastReason, stages }`, one level deep. `lastReason` is `undefined` unless the value is a named computed value that has run. |
| `isSorusError(error, tag?)` | Whether `error` is a `SorusError`; with `tag`, whether it is that error, narrowed to its class. |

## With Effect

A schema adds `ValueRejectedError` and `DecodeError`, each with the
`Schema.SchemaError` as `cause`: see [Schema-checked boxes](https://sorus.frondruntime.dev/docs/effect/boxes.md).
A program's defect is logged, not thrown: see [Programs](https://sorus.frondruntime.dev/docs/effect/programs.md).

## See also

- [Error messages](messages.md): every message, its cause, and the fix.
- [Updates](https://sorus.frondruntime.dev/docs/state/updates.md): what an update undoes when it throws.
- [Reacting](https://sorus.frondruntime.dev/docs/state/reacting.md): watch and autorun, and their first run.
- [Testing](testing.md): asserting on a rejected write.
