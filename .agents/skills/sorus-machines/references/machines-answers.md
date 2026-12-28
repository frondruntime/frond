# Machines: Check, Table shape, Answers, With Effect

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/machines/machines.md, its sections "Check", "Table shape", "Answers", "With Effect".

Sections: Check, Table shape, Answers, With Effect.

## Check

`Machine.check(definition, { initial, final, crashed })` reads a table for
what its types cannot refuse and answers `{ unreachable, stuck,
waitsForever }`, each empty for a closed machine, so a test asserts the
result. It is pure: it reads the definition and runs nothing.

```ts
import { expect, test } from "bun:test";
import { Machine } from "@frondruntime/sorus-machine";
import { SignIn } from "./machines.ts";

test("the sign-in table is closed", () => {
  expect(
    Machine.check(SignIn.definition, {
      initial: "Collecting",
      final: ["SignedIn"],
      crashed: { Submitting: "Failed" },
    }),
  ).toEqual({ unreachable: [], stuck: [], waitsForever: [] });
});
```

- `unreachable` lists the states no path from `initial` enters, and
  `stuck` the states with no path to a state in `final`. A path follows
  the `to` of handle cells; an `ignore` or `reject` cell keeps the state.
  Each list judges every state on its own, so an unreachable state with no
  path to `final` is in both.
- `waitsForever` lists the waiting states, those some cell's `to` lists
  commands for, whose crash event cannot end the wait. `crashed` names, for each
  waiting state, the event `onCrash` sends from it. The event ends the wait
  when its cell is a handle cell that may move to a state that does not
  wait, or may ask for commands again (a list in its `to`, or its
  `ignoreCommands`); an
  `ignore` or `reject` cell, or a move only among waiting states without
  commands, leaves the machine waiting for a reply no runner was asked
  for. A waiting state `crashed` leaves out is listed too, so a new
  waiting state fails the test until its crash event is named.
- A cell's `to` names where its handler may move, not where it does: a
  path the table allows counts even when the handler never takes it. A
  state waits when some cell lists commands for it, so a move there whose
  list holds only `Machine.optional` commands may ask for none and still
  wait. The check reads the table, never the handlers.
- An `initial` or a `final` state the spec does not declare, an empty or
  repeated `final`, and a `crashed` entry whose key is not a waiting state
  or whose value is not a declared event throw `sorus-machine/check`, as
  does a definition `Machine.definition` did not make.

## Table shape

Write the table out: an object literal passed to `Machine.definition`, with
literal keys and no spread; each reason in `Machine.ignore` and
`Machine.reject` a string literal; `Machine.handle`'s options an object
literal whose `to` is an object literal of states to arrays of command
names, each a string literal or `Machine.optional` of one, and whose
reasons and `ignoreCommands` are arrays of string literals;
and `Machine.handle`, `Machine.ignore`, and `Machine.reject` called on
`Machine`, not destructured from it. The table is where a reader, person
or agent, sees every move a machine may make, and a tool that reads the
source finds the cells there. A spread, a computed key, a variable, or a
destructured `Machine` type-checks, so the compiler does not refuse it,
and it hides cells from both. A cell held in a constant and reused in
several places keeps its literal shape and passes.

The rule is a [Biome](https://biomejs.dev) plugin (Biome 2). Copy it into
the project as `machine-table.grit` and list it in `biome.json` under
`"plugins": ["./machine-table.grit"]`; `biome lint` then reports each
shape above. A `Machine.handle` call with several values that are not
literals reports the first.

```grit
language js

// The shape of a sorus-machine table: every cell written out where the table is declared.
// A Biome plugin: list this file under "plugins" in biome.json.
or {
  `Machine.definition($spec, $table)` where {
    $table <: not JsObjectExpression(),
    register_diagnostic(span=$table, message="sorus-machine: write the table inline, as an object literal.")
  },
  `Machine.definition($spec, $table)` where {
    $table <: contains or {
      JsSpread(),
      JsComputedMemberName()
    } as $hidden,
    register_diagnostic(span=$hidden, message="sorus-machine: write every cell of the table out, with literal keys and no spread.")
  },
  `Machine.$cell($reason)` where {
    $cell <: or {
      `ignore`,
      `reject`
    },
    $reason <: not JsStringLiteralExpression(),
    register_diagnostic(span=$reason, message="sorus-machine: name the reason as a string literal.")
  },
  `Machine.handle($options)` where {
    $options <: not JsObjectExpression(),
    register_diagnostic(span=$options, message="sorus-machine: write Machine.handle's options inline, as an object literal.")
  },
  `Machine.handle($options)` where {
    $options <: JsObjectExpression(),
    $options <: contains or {
      JsIdentifierExpression(),
      JsShorthandPropertyObjectMember(),
      JsTemplateExpression(),
      JsStaticMemberExpression(),
      JsComputedMemberExpression(),
      JsCallExpression(),
      JsSpread(),
      JsComputedMemberName(),
      JsConditionalExpression(),
      JsLogicalExpression(),
      JsBinaryExpression()
    } as $value where { $value <: not within `Machine.optional($command)` },
    register_diagnostic(span=$value, message="sorus-machine: list states, reasons, and each state's commands in Machine.handle as string literals, wrapping a command that may be left out in Machine.optional.")
  },
  `Machine.handle($options)` where {
    $options <: contains JsObjectExpression() as $entry where {
      $entry <: within JsArrayExpression()
    },
    register_diagnostic(span=$entry, message="sorus-machine: list states, reasons, and each state's commands in Machine.handle as string literals, wrapping a command that may be left out in Machine.optional.")
  },
  `Machine.optional($command)` where {
    $command <: not JsStringLiteralExpression(),
    register_diagnostic(span=$command, message="sorus-machine: name the command in Machine.optional as a string literal.")
  },
  `$pattern = Machine` where {
    $pattern <: JsObjectBindingPattern(),
    register_diagnostic(span=$pattern, message="sorus-machine: call Machine.handle, Machine.ignore, and Machine.reject on Machine, not destructured.")
  }
}
```

## Answers

| Call | Answers |
| --- | --- |
| `Machine.spec({ states, events, commands?, reject?, ignore? })` | The spec: each group a record of tags to records of field schemas; `reject` and `ignore` arrays of reasons. |
| `Machine.definition(spec, table)` | The definition: `table` holds a cell for every state and event. |
| `Machine.ignore(reason)`, `Machine.reject(reason)` | A cell that skips or refuses the event for `reason`. |
| `Machine.handle({ to?, ignore?, reject?, ignoreCommands? })` | A cell whose handler moves to a state `to` names, asking for the commands `to` lists for it, in order, then any of them again; or skips or refuses with a listed reason. A skip may ask for commands among `ignoreCommands`. |
| `Machine.optional(command)` | An entry of a `to` list that a move may leave out or repeat. |
| `Machine(definition, behavior)` | The class; `behavior` holds a handler for every handle cell. |
| `Class.make(realm, initial, { name? })` | A machine in `realm` at `initial`. `name` names its box, `<name>.state`, `<name>.last`, and each send's update `<name>.send`. |
| `Class.transition(state, event)` | One step outside any realm: `{ kind: "to", state, commands }`, `{ kind: "ignore", reason, commands }`, or `{ kind: "reject", reason }`. |
| `Class.definition` | The definition the class was built from. |
| `machine.send(event)` | Runs the table on `event` in an update; answers `undefined`. |
| `machine.$state` | `Computed<State>`. |
| `machine.$last` | `Computed<Last \| undefined>`: `{ kind: "to", event, from, to }`, `{ kind: "ignore", event, reason }`, or `{ kind: "reject", event, reason }`; `undefined` before the first send. It rolls back with its update. |
| `machine.peek()` | The state, untracked. |
| `machine.realm` | The realm the machine lives in. |
| `Machine.attach(machine, run)` | Attaches the runner; answers detach. |
| `Machine.attached(machine)` | Whether a runner is attached. |
| `Machine.check(definition, { initial, final, crashed })` | `{ unreachable, stuck, waitsForever }`, frozen arrays of states in the spec's order; each empty for a closed machine. |
| `CheckOptions`, `CheckResult` | The types of `Machine.check`'s options and answer. |
| `CommandOf<typeof machine>`, `EventOf<typeof machine>` | The union of the machine's commands, and of its events. |

## With Effect

`Machine.attachScoped(machine, { run, onCrash })` attaches the runner for
as long as the caller's scope. `run` answers an `Effect<void, unknown, R>`,
and each command runs in a fiber of its own, forked after its update
lands, so commands run concurrently and start in the order they were asked
for. `run` sends the reply event itself. `onCrash(command, cause)` is
required: when `run` fails, dies, or is interrupted, the machine is in a state that waits
for a reply that will not come, and `onCrash` answers the event that
leaves it, or `undefined` to send nothing. The event is typed by the spec.
An interruption while the runner stays attached, such as `Effect.interrupt`
in `run`, a join of a fiber something else interrupted, or an interrupt of
the command's own fiber from outside, goes to
`onCrash` with its cause, as a failure does, since the state still waits.
A throw in `onCrash`, or a send of its event that throws, is reported to
the realm's `onError`. Closing the scope detaches the runner and
interrupts the commands still running; so does `Realm.dispose`. A command
interrupted by that detach sends nothing and `onCrash` is not called, so
its state stays waiting until the application sends the reply or a
`Restart` its table declares; a failure or defect its cleanup adds goes to
the realm's `onError`. A runner
already attached fails the effect with the defect
`sorus-machine/runner-attached`, a runner without `run` and `onCrash`
with `sorus-machine/runner`, and a scope already closed with
`sorus-machine/scope-closed`, before it takes a pending command.

```ts
import { Machine } from "@frondruntime/sorus-machine";
import { Effect } from "effect";

// A machine takes one runner at a time, so this one has its own instance.
export const scopedSignIn = SignIn.make(realm, { _tag: "Collecting" });

export const runSignIn = Machine.attachScoped(scopedSignIn, {
  run: (command) =>
    Effect.tryPromise(() => signInRequest(command.email, command.password)).pipe(
      Effect.match({
        onSuccess: (user) =>
          scopedSignIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
        onFailure: (error) =>
          scopedSignIn.send({
            _tag: "Failed",
            attempt: command.attempt,
            error: String(error.cause),
          }),
      }),
    ),
  // A defect in run, or in a send it makes, still answers the attempt.
  onCrash: (command) => ({ _tag: "Failed", attempt: command.attempt, error: "crashed" }),
});
```
