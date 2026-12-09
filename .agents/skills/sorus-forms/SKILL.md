---
name: sorus-forms
description: "Use when building a form on Sorus with @frondruntime/sorus-form (alpha): Form.Class, Form.state, fields, groups, lists, issue codes, validation, Form.checkEffect, submit, reject, and the React hooks useForm, useField, useSubmit. For state outside a form use sorus-state."
---

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Forms on Sorus

Declares a form whose schemas are its validation, states every part in the class body, shows its issues, and submits it, through `@frondruntime/sorus-form` and `@frondruntime/sorus-form-react`.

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
   `write.modify($box, (draft) => { ... })` drafts arrays and plain
   objects, takes no updater function, and throws
   `sorus/modify-not-draftable` on any other value; a collection takes
   `write.upsert`, `write.remove`, and `write.replaceAll`; an atom takes `write.changed`. An update that throws
   is rolled back, but only its writes: a request sent inside the recipe
   has gone out. Run an effect that cannot be taken back after the update,
   from a `Realm.watch`
   (<https://sorus.frondruntime.dev/docs/state/reacting>).

## Rules

13. **A form is a `Form.Class`, from `@frondruntime/sorus-form`, with one
    `readonly state = Form.state(this, { ... })` in its body.** The
    package is an alpha on its own version line, installed as
    `@frondruntime/sorus-form@next` with `@frondruntime/sorus-form-react@next`
    for React; any alpha may change its API. A form is plain state: every
    `$` member of a part is a computed value read with `read`.
    - Declare fields with `Form.field(schema)`, where the schema's encoded
      side is the input and each check carries an `{ issue }` code; nest
      `Form.group({ dependencies, fields })` and `Form.list(item)`. An issue
      is stored as `{ code, params }`, never as text: the renderer turns a
      code into text.
    - The state holds one entry per part, no more and no fewer, or the
      class does not compile: a field's `initial` (an input, written once)
      or `$initial` (a computed value the baseline follows until the user
      changes the field), and any of `$issues`, `$isDisabled`, and
      `$isIncluded` (an optional part's only) as computed values. A list's
      entry holds `initial`; a group stated by its holder holds `fields`,
      and a group that states itself takes `(group) => ({ ... })`.
    - Read across parts in those computed values, through `$output`, never
      in a schema filter; a check that reaches a server is
      `Form.checkEffect(field, run)`, placed as that field's `$issues`. A
      registered code in a computed value's array keeps its type with
      `as const`. A number or a date typed into a box is `Form.NumberInput`
      or `Form.DateInput`: Effect's string-to-number schemas alone accept
      an empty box.
    - Submit with `form.submit(run)`, or `useSubmit(form, run)` in React: it
      fails with `FormInvalidError` after showing and focusing the issues,
      holds `$isSubmitting` until `run` ends, and refuses a second submit
      with `FormSubmittingError`. A server's refusal goes back through
      `form.reject(issues)` inside `run`, which ends the submit `Invalid`;
      read how the last submit ended from `form.$submitOutcome`, never from
      a box of the application's.
    - Start a form from a saved record by reading it once in the body
      (`Source.peek` or `Realm.untracked`) into each entry's `initial`;
      take a refetched one with
      `form.reset(form.encode(saved), { keepDirty: true })`. A `$initial`
      field takes nothing from it: its computed value reads the record.
      Send `$dirtyDecoded` as a patch.
    - In React, make the form with `useForm(Class, dependencies)` under a
      `RealmProvider`, or take it as a prop; render each input with
      `useField(field)`; read a flag with `useValue(part.$isBusy)` or
      several with `usePartState(part)`; show `$error`, not `$issue`. Never
      read `Form.bind` through `useSelect`, never keep a submitting flag or
      a last-submit status in `useState`, and never dispose a form
      `useForm` made.
      (<https://sorus.frondruntime.dev/docs/forms/forms>)

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [forms.md](references/forms.md) | declaring a form, its state, its checks, its issue codes, and its submit |
| [forms-react.md](references/forms-react.md) | the React hooks, every call and member a part answers, and every error the kit throws |

## Another skill applies

- `sorus-state`: the realm a form lives in, and state outside the form that its entries read.
- `sorus-react-components`: a component around the form that reads other state with `useValue`.
- `sorus-with-effect`: a schema-checked box or model the form's submit writes to.
- `sorus-testing-and-errors`: a test of a form's model.

`node_modules/@frondruntime/sorus/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every published Sorus package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
