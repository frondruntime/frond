---
name: sorus-machines
description: "Use when state moves through named steps on Sorus with @frondruntime/sorus-machine, built on Effect: Machine.spec, Machine.definition, the Machine class, make, send, $state, $last, commands, the runner Machine.attach or attachScoped, and Machine.check. For a plain flag or a box use sorus-state."
---

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Machines on Sorus

Declares a closed state machine whose states, events, and commands are Effect schemas, fills a cell for every state and event, writes a pure handler for each cell that moves, attaches the runner that does the work a move asks for, and checks the table with `Machine.check`, through `@frondruntime/sorus-machine`.

## Every skill assumes

For an agent writing an application on Sorus. Sorus is not Pinia, Vue's
store; it shares no API with it. Import the modules from
`@frondruntime/sorus`, whose boxes and models take no schema, or, opt-in on
Effect, from `@frondruntime/sorus-effect`, whose modules hold the same
members and add `Box.schema` and `Model.Schema` to check a schema (`effect`
is its peer dependency); the hooks come from `@frondruntime/sorus-react`.
Every call is a member of its type's module, and the module's name is also
the type: `const $count: Box<number> = Box.make(realm, 0)`, `Realm.update`,
`Stage.apply`, `Model.Class`. Import from one of the two packages in a
file, never both: each exports its own `Box`. The full documentation is at
<https://sorus.frondruntime.dev/docs/start>; this page is what to keep in
mind while writing code.

1. **`$` means observable.** A name that starts with `$` is a box, a
   computed value, an atom, or a collection. Everything else is plain,
   `readonly` data: read it anywhere, never write it.

2. **Read with the `read` a place hands out.** An observable has no read
   or write methods. `Computed.make`, `Computed.fn`, `Realm.watch`'s select,
   `Realm.autorun`, `Realm.update`, `Realm.untracked`, and `useSelect` each pass their
   function a `read`: `Computed.make(realm, (read) => read($a) + 1)`.
   Never keep a `read` past its place: outside every place of its realm
   it throws, and inside another it reads as that place's `read`. Pass it
   down instead. Outside every place, such as an event handler or a test,
   `Source.peek($x)` reads one value and `Realm.untracked(realm, (read) =>
   ...)` several. `Realm` has no read or peek member: each member of
   `Realm` takes a realm, and `Source.peek` takes the realm from `$x`.

3. **Write with the `write` that `Realm.update` hands out.**
   `Realm.update(realm, (read, write) => { ... })`: `write($box, value)` replaces a
   value, and is the only write for a number, a string, a boolean, or any
   value but an array or a plain object: `write($count, read($count) + 1)`;
   `write.modify($box, (draft) => { ... })` drafts arrays and plain objects, takes no
   updater function, throws `sorus/modify-not-draftable` on any other value, and
   throws `sorus/modify-in-place` on a write to a class instance in the draft; a collection takes
   `write.upsert`, `write.remove`, and `write.replaceAll`; an atom takes `write.changed`. An update that throws
   is rolled back, but only its writes: a request sent inside the recipe
   has gone out. Run an effect that cannot be taken back after the update,
   from a `Realm.watch`
   (<https://sorus.frondruntime.dev/docs/state/reacting>).

## Rules

14. **State that moves through named steps is a machine, from
    `@frondruntime/sorus-machine`: `class X extends Machine(definition,
    behavior) {}`, made by `X.make(realm, initial)`.** It is built on
    Effect. A machine is plain state: `$state` and `$last` are computed
    values read with `read`, and only `send` moves it.
    - Declare `Machine.spec({ states, events, commands, reject, ignore })`
      with Effect field schemas, then `Machine.definition(spec, table)` with
      a cell for every state and event: `Machine.ignore(reason)`,
      `Machine.reject(reason)`, or `Machine.handle({ to: { Submitting:
      ["SendPassword"] }, ignore, reject, ignoreCommands })`, whose `to`
      lists each state's exact commands (`Machine.optional("X")` for one a move may skip), each list inline: a list or cell a condition chose compiles no move. An impossible pair is `ignore` with a reason, never
      left out or a do-nothing handler. Write the table in literals with no spread, and test it with `Machine.check`.
    - `behavior` holds a handler for every handle cell and no other. A handler is pure: it returns `kit.to(state, ...commands)`, the listed
      ones first and in order, `kit.ignore(reason, ...commands)`, or `kit.reject(reason)`, never
      sends, writes, stages, fetches, or reads the clock (only a send
      throws), and puts data that must match the state in the state.
    - Work a move needs is a command, done by the one runner
      `Machine.attach(machine, run)` attaches, or
      `Machine.attachScoped(machine, { run, onCrash })` with Effect; the
      runner replies with `send`, and `onCrash` names the event a crashed
      command sends, or an interruption unless the runner detaches. Attach it outside any update, before the first send that asks for a
      command. A send in a stage recipe throws; one beside an open stage
      outlives its drop. A reply carries its attempt, which the waiting
      state also holds, and the handler skips a stale one with `kit.ignore`.
    - Never write the machine's box, keep its state in a second box, or
      track "loading" beside it: the waiting state is the loading flag. A
      refusal reads from `$last`, not from a throw.
    - Save `machine.peek()` and pass it to `make` to restore;
      `read.snapshot` refuses a machine.
      (<https://sorus.frondruntime.dev/docs/machines/machines>)

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [machines.md](references/machines.md) | declaring a machine, its table, its handlers, its runner, and what history may write back |
| [machines-answers.md](references/machines-answers.md) | checking a table with Machine.check, the table-shape lint rule, every call and member a machine answers, and the runner as a scoped Effect |

## Another skill applies

- `sorus-state`: the realm a machine lives in, and computed values that read its state.
- `sorus-saving-and-history`: the change stream, revert, and replay that history writes a machine through.
- `sorus-testing-and-errors`: a test of a machine, and an error it throws.

`node_modules/@frondruntime/sorus/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every published Sorus package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
