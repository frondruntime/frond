# Machines: Install, Example, Rules

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/machines/machines.md, its sections "(introduction)", "Install", "Example", "Rules".

Sections: Install, Example, Rules.

`@frondruntime/sorus-machine` is a closed state machine on Sorus, built on
Effect: the spec's states, events, and commands are Effect schemas, and the
table names, for every state and every event, what may happen. A machine is
plain state in a realm, so its state is read with `read` like any value,
and only `send` moves it. The package imports Effect and carries Sorus's
version, in its 1.0 beta under the `next` dist-tag.

## Install

Every package installs with `@next`: `latest` names an older line, which
the beta packages' peer ranges do not accept.

```bash
bun add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect
# or npm install, pnpm add, yarn add
```

## Example

The spec declares each state, event, and command as a tag and its fields,
and the reasons an event may be refused (`reject`) or skipped (`ignore`).
Each value carries its tag in `_tag`.

```ts
import { Realm } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";
import { Schema } from "effect";

export const realm = Realm.make();

const spec = Machine.spec({
  states: {
    Collecting: { error: Schema.optional(Schema.String) },
    Submitting: { attempt: Schema.Number },
    SignedIn: { user: Schema.String },
  },
  events: {
    Submit: { attempt: Schema.Number, email: Schema.String, password: Schema.String },
    Accepted: { attempt: Schema.Number, user: Schema.String },
    Failed: { attempt: Schema.Number, error: Schema.String },
    SignOut: {},
  },
  commands: {
    SendPassword: { attempt: Schema.Number, email: Schema.String, password: Schema.String },
  },
  reject: ["busy", "signed-in"],
  ignore: ["late", "stale", "signed-out"],
});
```

`Machine.definition(spec, table)` is the table: one cell for every state
and every event, so a pair nobody thought about does not compile.
`Machine.reject(reason)` refuses the event and `Machine.ignore(reason)`
skips it, both with a reason the spec declares. `Machine.handle({ to,
ignore?, reject?, ignoreCommands? })` runs a handler, which may move only
to a state `to` names, skip or refuse only with the reasons listed. `to`
names, for each state, the commands a move there asks for:
`{ Submitting: ["SendPassword"] }` is a move that must ask for
`SendPassword`, `{ SignedIn: [] }` one that asks for nothing. A command
that is needed on some paths only, or a number of times, is written
`Machine.optional("Release")`: a move may ask for it, or not.

```ts
import { Machine } from "@frondruntime/sorus-machine";

const definition = Machine.definition(spec, {
  Collecting: {
    Submit: Machine.handle({ to: { Submitting: ["SendPassword"] } }),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.ignore("signed-out"),
  },
  Submitting: {
    Submit: Machine.reject("busy"),
    Accepted: Machine.handle({ to: { SignedIn: [] }, ignore: ["stale"] }),
    Failed: Machine.handle({ to: { Collecting: [] }, ignore: ["stale"] }),
    SignOut: Machine.handle({ to: { Collecting: [] } }),
  },
  SignedIn: {
    Submit: Machine.reject("signed-in"),
    Accepted: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
    SignOut: Machine.handle({ to: { Collecting: [] } }),
  },
});
```

`Machine(definition, behavior)` is the class. `behavior` holds a handler for
exactly the handle cells: a missing one and one for an `ignore` or `reject`
cell do not compile. A handler takes the state and the event, narrowed to
their tags, and a kit typed by its cell: `kit.to(state, ...commands)`,
`kit.ignore(reason, ...commands)`, `kit.reject(reason)`. `kit.to` takes the
commands its cell lists for that state first, in the order listed, then any
number of that state's commands again, optional ones included, so a move
that leaves a required command out, puts it out of order, or asks for one
the cell does not list does not compile. A list whose type does not say
which commands it holds, in order, compiles no move to that state: an
`Array<"SendPassword">`, an entry chosen by a condition, required or
optional, lists a condition chose between that name different commands,
and a cell a condition chose between two cells.
Write the list inline, or give each case its own cell. A send checks the same at run
time, for a cell JavaScript built or a cast: a missing or out-of-order
command throws `sorus-machine/missing-command` and an unlisted one
`sorus-machine/undeclared-outcome`. An ignore keeps
the state and reports the ignore in `$last`; the commands it asks for are
those the cell lists in `ignoreCommands`, such as releasing what a stale
reply carried, and they do not make the state a waiting one. A class may add members, which
read `this.realm` and the machine's computed values.

```ts
import { Computed } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";

export class SignIn extends Machine(definition, {
  Collecting: {
    Submit: (_state, event, kit) =>
      kit.to(
        { _tag: "Submitting", attempt: event.attempt },
        {
          _tag: "SendPassword",
          attempt: event.attempt,
          email: event.email,
          password: event.password,
        },
      ),
  },
  Submitting: {
    Accepted: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "SignedIn", user: event.user })
        : kit.ignore("stale"),
    Failed: (state, event, kit) =>
      event.attempt === state.attempt
        ? kit.to({ _tag: "Collecting", error: event.error })
        : kit.ignore("stale"),
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  SignedIn: {
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
}) {
  // A class may add members; they read the machine like any value.
  readonly $isBusy = Computed.make(this.realm, (read) => read(this.$state)._tag === "Submitting");
}
```

`SignIn.make(realm, initial, { name? })` is the only way to make a machine;
`new` throws. The runner is attached with `Machine.attach(machine, run)`:
each command a move asks for reaches it once, after its update lands, and
the runner replies by sending an event.

```ts
import { Machine } from "@frondruntime/sorus-machine";

export const signIn = SignIn.make(realm, { _tag: "Collecting" }, { name: "signIn" });

// The runner does the work a move asks for, and replies with an event.
const signInRequest = (email: string, password: string): Promise<string> =>
  password === "secret" ? Promise.resolve(email) : Promise.reject(new Error("wrong password"));

export const detach = Machine.attach(signIn, (command) => {
  signInRequest(command.email, command.password).then(
    (user) => signIn.send({ _tag: "Accepted", attempt: command.attempt, user }),
    (error: Error) =>
      signIn.send({ _tag: "Failed", attempt: command.attempt, error: error.message }),
  );
});
```

`send(event)` runs the cell for the current state and the event inside an
update. `$state` is the state and `$last` what the last send did, both
computed values.

```ts
import { Computed } from "@frondruntime/sorus";

export const submit = (attempt: number, email: string, password: string): void => {
  signIn.send({ _tag: "Submit", attempt, email, password });
};

// The state is read like any value; $last says what the last send did.
export const status = Computed.make(realm, (read) => {
  const state = read(signIn.$state);
  return state._tag === "Collecting" ? (state.error ?? "") : state._tag;
});
```

`SignIn.transition(state, event)` runs one step of the table outside any
realm, for tests and tools.

```ts
export const step = SignIn.transition(
  { _tag: "Submitting", attempt: 1 },
  { _tag: "Accepted", attempt: 2, user: "a@b.c" },
);
// step is { kind: "ignore", reason: "stale", commands: [] }
```

## Rules

- Only `send` moves a machine. `$state` and `$last` are computed values,
  and the box behind them refuses any other write: a `write`, a stage, or a
  tool throws a `ValueRejectedError` whose `cause` carries
  `sorus-machine/history-write`. A state the table does not
  reach cannot be written, and no write reaches the box while a stage is
  open in its realm, visible or not.
- Every value is decoded against the spec before it is used: the initial
  state at `make`, each event at `send`, and the state and commands a
  handler returns. A field the schema does not declare is an error, and a
  decoded value is frozen, arrays, plain objects, and symbol-keyed fields
  inside it included; an instance of a class, such as a `Date`, is kept
  as decoded, not frozen.
  A refused value throws `sorus-machine/state-rejected`,
  `sorus-machine/event-rejected`, or `sorus-machine/command-rejected`.
- A handler answers only what its cell lists. The kit is typed by the cell,
  so another state, reason, or command does not compile; a cast that gets
  one past the compiler throws `sorus-machine/undeclared-outcome` at the
  send, and a value the kit did not build throws
  `sorus-machine/handler-result`. The table is checked at
  `Machine.definition` (`sorus-machine/table`) and the handlers at
  `Machine(...)` (`sorus-machine/behavior`), so a table JavaScript built
  fails where it is declared, not on the first send.
- A handler is pure: it returns an outcome and does nothing else. It
  writes no box, opens, updates, or applies no stage, and does no outside
  work; work goes in a command, which the runner does after the update
  lands. Only a send while a handler runs, to any machine and from
  `transition` too, is refused at run time
  (`sorus-machine/send-in-send`); the rest is the author's to keep,
  because `SignIn.transition` and every send run the same handler, and a
  write there lands wherever it runs. Data that must match the state is
  a field of the state: a move and a write staged elsewhere cannot land
  together, since a send inside a stage recipe throws.

```ts
import { Box, Realm } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";

// Wrong: the handler writes a box. Nothing refuses it at run time.
// SignIn.transition runs the same handler for a test, so the write lands
// there too, and the reason the state is Collecting lives outside it.
export const $error = Box.make(realm, "");

export class Impure extends Machine(definition, {
  Collecting: {
    Submit: (_state, event, kit) =>
      kit.to(
        { _tag: "Submitting", attempt: event.attempt },
        {
          _tag: "SendPassword",
          attempt: event.attempt,
          email: event.email,
          password: event.password,
        },
      ),
  },
  Submitting: {
    Accepted: (_state, event, kit) => kit.to({ _tag: "SignedIn", user: event.user }),
    Failed: (_state, event, kit) => {
      Realm.update(realm, (_read, write) => write($error, event.error));
      return kit.to({ _tag: "Collecting" });
    },
    SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }),
  },
  SignedIn: { SignOut: (_state, _event, kit) => kit.to({ _tag: "Collecting" }) },
}) {}

// Right: the error is a field of the state the handler returns, as in
// SignIn: Failed returns kit.to({ _tag: "Collecting", error: event.error }).
```

- `send` opens an update, or joins the one it is called in. A throw rolls
  the whole update back, the machine's move and its commands with it. A
  rejected event does not throw: it lands, with
  `{ kind: "reject", event, reason }` in `$last`, so a refusal is read the
  way a move is. A send inside a stage recipe of the machine's realm throws
  `sorus-machine/send-in-stage`: a stage can be dropped and replays its
  recipe when applied, so a move there would report a state that never
  lands. A machine moves around stages: a send beside an open stage lands
  at once and stays when the stage is dropped, so a move that must follow
  the staged work is sent after the stage is applied.
- A move that asks for commands throws `sorus-machine/no-runner` when no
  runner is attached, so a request for work is never lost silently.
- A command reaches the runner once, after its update lands, outside any
  update, in the order the sends asked for it. A command of an update that
  rolled back never reaches it. A runner that throws is reported to the
  realm's `onError`, and the next command still runs; the state stays
  where the move left it, so a runner whose work can fail sends the
  failure event itself, or uses `attachScoped`, whose `onCrash` names the
  event a crash sends.
- One runner per machine: a second `attach` throws
  `sorus-machine/runner-attached`. `attach` inside an update or a stage
  recipe throws `sorus-machine/attach-in-update`, since the update could
  still roll back the commands it would hand over. Detach is idempotent; `Realm.dispose`
  detaches too, and `testRealm` reports a runner left attached as
  `Machine.attach`. A command not yet delivered when its runner detaches
  stays pending, and the next runner receives it when it attaches, in
  order, so a state waiting on it still gets its reply. A pending command
  whose move history took back (an undo of the send, including one an
  earlier `Realm.onUpdate` listener makes before delivery) is not
  delivered. A command of an update that rolled back is forgotten at the
  machine's next delivery or attach outside an update, or at
  `Realm.dispose`, which discards the pending commands; until then it is
  never delivered, and no write can bring it back. A command can arrive
  after the state moved on; the table skips its late reply the way it
  skips any stale one.
- A reply from an earlier attempt carries the attempt it answers, and the
  handler compares it with the state's (`event.attempt === state.attempt`),
  skipping a stale one with `kit.ignore`. The machine does not number
  attempts itself: what identifies one is the application's.
- History writes back only what the machine held. Replaying or reverting
  a record of `Realm.onUpdate` writes a value this machine produced, and
  never a state that waits for a command's reply (a state the move into it
  asked for commands), because the reply would never come, nor a value of
  an update that rolled back: such a write is refused the same way. Each record is checked as it
  is written.
- `make` may start in any state, a waiting one included, so a restored
  session resumes where it stopped; the application then sends the reply
  itself or a `Restart` event its table declares.
- `read.snapshot` and `write.restore` do not cover a machine: its box holds
  more than its state, and restoring it would skip its checks. They throw
  `sorus/snapshot-not-state`. Save `machine.peek()` and pass it to `make`
  instead.
