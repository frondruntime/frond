// Printed by docs/public/react/forms.md.
import { Frond } from "@frondruntime/core";
import { FrondProvider, useHandle, useNode } from "@frondruntime/react";
import { Box, type Realm, Source } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { useField, useForm, usePartState, useSubmit } from "@frondruntime/sorus-form-react";
import { RealmProvider, useValue } from "@frondruntime/sorus-react";
import { Effect, Schema } from "effect";

// #region lobby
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
// #endregion

// #region unwrap
// A call fails with `Failed`, `Defect`, or `Interrupted`; a form reads an Effect `Exit`.
export const unwrapped = <A, E>(call: Effect.Effect<A, Frond.ReadError<E>>): Effect.Effect<A, E> =>
  Effect.catchTags(call, {
    Failed: (error) => Effect.fail(error.failure),
    Defect: (error) => Effect.die(error.defect),
    Interrupted: () => Effect.interrupt,
  });
// #endregion

// #region form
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
// #endregion

// #region draft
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
// #endregion
