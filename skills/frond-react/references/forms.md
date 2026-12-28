# Forms

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/react/forms.md.

Sections: Example, A draft held by a node, Rules, See also.

## Example

A [Sorus Form](https://sorus.frondruntime.dev/docs/forms/forms), installed as
`@frondruntime/sorus-form@next` and `@frondruntime/sorus-form-react@next`, submits with
`useSubmit(form, run)` and records how `run` ended in `form.$submitOutcome`, read from its Effect
`Exit`. `Lobby` creates a room by title and fails with `TitleTaken` when a room has it.

```tsx
import { Frond } from "@frondruntime/core";
import { Box, Source } from "@frondruntime/sorus";
import { Effect } from "effect";

class TitleTaken extends Frond.Failure.Tagged("TitleTaken")<{ readonly title: string }>({
  recovery: "none",
  report: "expected",
}) {}

export class Lobby extends Frond.Node(
  {
    name: "Lobby",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $titles: Box<ReadonlyArray<string>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $titles: Box.make(context.realm, ["general"] as ReadonlyArray<string>),
        });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      create: Frond.Operation(
        function* (context, title: string) {
          if (Source.peek(context.result.$titles).includes(title)) {
            return yield* Effect.fail(new TitleTaken({ title }));
          }
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$titles, [...read(context.result.$titles), title]);
            })
          );
          return title;
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

A call fails with `ReadError` ([Failures](https://frondruntime.dev/docs/failures/failures)), which holds the operation's
failure, a defect, and an interruption alike. `unwrapped` turns the call into an Effect that fails
with the failure alone, dies with the defect, and is interrupted when the call is, dropping the
interruption reason. The app writes it once; Frond ships none.

```tsx
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

// A call fails with `Failed`, `Defect`, or `Interrupted`; a form reads an Effect `Exit`.
export const unwrapped = <A, E>(call: Effect.Effect<A, Frond.ReadError<E>>): Effect.Effect<A, E> =>
  Effect.catchTags(call, {
    Failed: (error) => Effect.fail(error.failure),
    Defect: (error) => Effect.die(error.defect),
    Interrupted: () => Effect.interrupt,
  });
```

The form's `run` catches `TitleTaken` and places it on the title field with `form.reject`, which
ends the submit `Rejected`, fails it with `FormRejectedError`, and moves focus to the field. Outside a form, `Frond.runEffect` and
`Frond.Outcome.getOrThrow` ([Failures](https://frondruntime.dev/docs/failures/failures)) run a call to a promise instead.

```tsx
import { Frond } from "@frondruntime/core";
import { FrondProvider, useHandle } from "@frondruntime/react";
import { type Realm } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { useField, useForm, usePartState, useSubmit } from "@frondruntime/sorus-form-react";
import { RealmProvider } from "@frondruntime/sorus-react";
import { Effect, Schema } from "effect";

// The renderer turns an issue's code into text.
const messages: Readonly<Record<string, string>> = {
  required: "Enter a title.",
  taken: "A room has this title.",
};

export class NewRoom extends Form.Class({
  name: "new-room",
  fields: {
    title: Form.field(Schema.String.check(Schema.isNonEmpty({ issue: "required" })), {
      initial: "",
    }),
  },
}) {}

// The submit's run: a taken title becomes an issue on the title field.
export const createRoom =
  (lobby: Frond.OperationsOf<typeof Lobby>, form: NewRoom) =>
  ({ title }: { readonly title: string }) =>
    unwrapped(lobby.create(title)).pipe(
      Effect.catchTag("TitleTaken", () =>
        Effect.sync(() => form.reject([{ path: ["title"], code: "taken", params: {} }]))
      )
    );

export function NewRoomForm() {
  const lobby = useHandle(Lobby);
  const form = useForm(NewRoom);
  const submit = useSubmit(form, createRoom(lobby.operations, form));
  const { isBusy } = usePartState(form);
  const title = useField(form.fields.title);
  return (
    // As an action, a submit that dies reaches the error boundary.
    <form action={submit}>
      <input
        id={title.id}
        aria-label="Title"
        value={title.value}
        aria-invalid={title.invalid}
        aria-describedby={title.errorId}
        onChange={(event) => title.onChange(event.target.value)}
        onBlur={title.onBlur}
        ref={title.ref}
      />
      {title.error === undefined ? null : <p id={title.errorId}>{messages[title.error.code]}</p>}
      {/* Disabled only while busy: a click on an invalid form shows its issues. */}
      <button type="submit" disabled={isBusy}>
        Create
      </button>
    </form>
  );
}

// `realm` is the one the host passed to `Frond.Runtime.start`; useForm makes the form there.
export function NewRoomScreen(props: { readonly runtime: Frond.Runtime; readonly realm: Realm }) {
  const { runtime, realm } = props;
  return (
    <FrondProvider runtime={runtime}>
      <RealmProvider realm={realm}>
        <NewRoomForm />
      </RealmProvider>
    </FrondProvider>
  );
}
```

## A draft held by a node

`useForm` disposes its form when the component unmounts, so a draft that must outlive its screen
belongs to a node. `RoomDraft` makes the form on the runtime's realm in its acquire and disposes it
in the release, so the draft keeps its text while the node lives and goes when the node is evicted.
A component reads it with `useNode` and submits it with `useSubmit` as before. A submit started
outside React runs `form.submit` itself and settles its refusals: `FormInvalidError` and `FormRejectedError` mean the
form already shows its issues, and `FormSubmittingError` means another submit holds the form and
goes on.

```tsx
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { Source } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { useField, useSubmit } from "@frondruntime/sorus-form-react";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";

// The draft outlives the screen: a node made it, so leaving the screen keeps what was typed.
export class RoomDraft extends Frond.Node(
  { name: "RoomDraft", key: Frond.Key.singleton(), result: Frond.Result.type<NewRoom>() },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.acquireRelease(
          Effect.sync(() => NewRoom.make(context.realm)),
          (form) => Effect.sync(() => Form.dispose(form))
        );
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// The run of a draft's submit. Only a created room empties the draft, and only when the user
// typed nothing while it was made; a taken title keeps the text and shows its issue.
const createFromDraft =
  (lobby: Frond.OperationsOf<typeof Lobby>, draft: NewRoom) =>
  ({ title }: { readonly title: string }) =>
    unwrapped(lobby.create(title)).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (Source.peek(draft.fields.title.$value) === title) {
            draft.reset();
          }
        })
      ),
      Effect.catchTag("TitleTaken", () =>
        Effect.sync(() => draft.reject([{ path: ["title"], code: "taken", params: {} }]))
      )
    );

export function DraftForm() {
  const draft = useNode(RoomDraft).result;
  const lobby = useHandle(Lobby);
  // `useSubmit` already settles issues and a refused second submit on the form.
  const submit = useSubmit(draft, createFromDraft(lobby.operations, draft));
  const isBusy = useValue(draft.$isBusy);
  const title = useField(draft.fields.title);
  return (
    <form action={submit}>
      <input
        id={title.id}
        aria-label="Title"
        value={title.value}
        onChange={(event) => title.onChange(event.target.value)}
        ref={title.ref}
      />
      {title.error === undefined ? null : <p id={title.errorId}>{messages[title.error.code]}</p>}
      <button type="submit" disabled={isBusy}>
        Create
      </button>
    </form>
  );
}

// A submit started outside React, such as from a keyboard shortcut. The form shows its issues
// and the submit already running goes on, so every refusal ends the submit with nothing to do.
export const submitDraft = (runtime: Frond.Runtime) =>
  Effect.gen(function* () {
    const { result: draft } = yield* runtime.handle(RoomDraft).read;
    yield* draft.submit(createFromDraft(runtime.handle(Lobby).operations, draft)).pipe(
      Effect.asVoid,
      Effect.catchTags({
        FormInvalidError: () => Effect.void,
        FormRejectedError: () => Effect.void,
        FormSubmittingError: () => Effect.void,
      })
    );
  });
```

## Rules

- Unwrap a call before `run` answers. A call passed as it is ends every submit `Failure`, a failure under
  the tag `Failed` and a defect under `Defect`, so a catch by the failure's own tag never matches.
- Catch the failure inside `run` and place it with `form.reject`, so the submit ends `Rejected`
  with the issue on its field instead of `Failure`. `Invalid` means `run` never ran.
- Disable the submit button on `isBusy` alone, never on `!isValid`: a submit shows and focuses
  every issue, and an untouched empty field reads invalid while showing none.
- Put Sorus React's `RealmProvider` under `FrondProvider`, with the realm the runtime started with,
  because `useForm` makes the form in the provider's realm and `FrondProvider` gives none.
- Reset or change a form after the call answers, from the component or the form's own methods, never inside a `Frond.Journal.update` recipe. `form.reset()` runs its own `Realm.update`, which Sorus refuses inside a stage recipe (`sorus/realm-write-in-recipe`): the section dies and nothing of its stage lands. A reset after the stage lands is a separate update, so a watcher can see the operation's result with the draft still filled for one notification.
- Make a form that outlives its screen in a node's acquire, on `context.realm`, with
  `Form.dispose` as its release ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)). Evicting the
  node interrupts a submit still running on it.
- Settle `FormInvalidError`, `FormRejectedError`, and `FormSubmittingError` where a submit starts outside `useSubmit`.
  `useSubmit` already does: its promise rejects only when `run` dies.
- Pass the handler as `<form action>`, not `onSubmit`: a submit that dies rejects the handler's
  promise, which React sends to the error boundary only from an action.

## See also

- [Operations](https://frondruntime.dev/docs/work/operations): declaring and calling an operation
- [Failures](https://frondruntime.dev/docs/failures/failures): `ReadError`, outcomes, and failure classes
- [React](react.md): `useHandle` and the other hooks
- [Sorus Forms](https://sorus.frondruntime.dev/docs/forms/forms): fields, issues, and submit
