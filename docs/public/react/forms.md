---
title: Forms
description: Read when a Sorus Form submits through a Frond operation, to show the operation's failure on a field and keep defects and interruptions apart.
---

## Example

A [Sorus Form](https://sorus.frondruntime.dev/docs/forms/forms), installed as
`@frondruntime/sorus-form@next` and `@frondruntime/sorus-form-react@next`, submits with
`useSubmit(form, run)` and records how `run` ended in `form.$submitOutcome`, read from its Effect
`Exit`. `Lobby` creates a room by title and fails with `TitleTaken` when a room has it.

<!-- region forms.tsx#lobby -->

A call fails with `ReadError` ([Failures](../failures/failures.md)), which holds the operation's
failure, a defect, and an interruption alike. `unwrapped` turns the call into an Effect that fails
with the failure alone, dies with the defect, and is interrupted when the call is, dropping the
interruption reason. The app writes it once; Frond ships none.

<!-- region forms.tsx#unwrap -->

The form's `run` catches `TitleTaken` and places it on the title field with `form.reject`, which
ends the submit `Rejected`, fails it with `FormRejectedError`, and moves focus to the field. Outside a form, `Frond.runEffect` and
`Frond.Outcome.getOrThrow` ([Failures](../failures/failures.md)) run a call to a promise instead.

<!-- region forms.tsx#form -->

## A draft held by a node

`useForm` disposes its form when the component unmounts, so a draft that must outlive its screen
belongs to a node. `RoomDraft` makes the form on the runtime's realm in its acquire and disposes it
in the release, so the draft keeps its text while the node lives and goes when the node is evicted.
A component reads it with `useNode` and submits it with `useSubmit` as before. A submit started
outside React runs `form.submit` itself and settles its refusals: `FormInvalidError` and `FormRejectedError` mean the
form already shows its issues, and `FormSubmittingError` means another submit holds the form and
goes on.

<!-- region forms.tsx#draft -->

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
  `Form.dispose` as its release ([Lifetime and cleanup](../failures/lifetime.md)). Evicting the
  node interrupts a submit still running on it.
- Settle `FormInvalidError`, `FormRejectedError`, and `FormSubmittingError` where a submit starts outside `useSubmit`.
  `useSubmit` already does: its promise rejects only when `run` dies.
- Pass the handler as `<form action>`, not `onSubmit`: a submit that dies rejects the handler's
  promise, which React sends to the error boundary only from an action.

## See also

- [Operations](../work/operations.md): declaring and calling an operation
- [Failures](../failures/failures.md): `ReadError`, outcomes, and failure classes
- [React](react.md): `useHandle` and the other hooks
- [Sorus Forms](https://sorus.frondruntime.dev/docs/forms/forms): fields, issues, and submit
