# Forms: React, Answers, Errors

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/forms/forms.md, its sections "React", "Answers", "Errors".

Sections: React, Answers, Errors.

## React

`@frondruntime/sorus-form-react` adds the hooks a view needs, and peers on
`react` alone, never `react-dom`. Every hook but `useFormContext` takes its
part, and a part carries its realm, so only `useForm` needs a
`RealmProvider`.

```tsx
import type { Box } from "@frondruntime/sorus";
import {
  FormProvider,
  useField,
  useForm,
  useFormContext,
  usePartState,
  useSubmit,
} from "@frondruntime/sorus-form-react";
import { SignUp, send } from "./forms.ts";

// The renderer turns an issue's code into text.
const messages: Readonly<Record<string, string>> = {
  required: "Enter an email.",
  email: "Enter a valid email.",
  taken: "This email is taken.",
  too_short: "Use at least 8 characters.",
  mismatch: "The passwords differ.",
};

export const SignUpPage = ({ taken }: { readonly taken: Box<ReadonlySet<string>> }) => {
  // One form while the page is mounted; disposed on unmount.
  const form = useForm(SignUp, { taken });
  const submit = useSubmit(form, send);
  const { isBusy } = usePartState(form);
  return (
    <FormProvider form={form}>
      <form onSubmit={submit}>
        <TextInput name="email" label="Email" />
        <TextInput name="password" label="Password" />
        <TextInput name="confirm" label="Repeat password" />
        <button type="submit" disabled={isBusy}>
          Sign up
        </button>
      </form>
    </FormProvider>
  );
};

const TextInput = ({
  name,
  label,
}: {
  readonly name: "email" | "password" | "confirm";
  readonly label: string;
}) => {
  const props = useField(useFormContext(SignUp).fields[name]);
  return (
    <>
      <label htmlFor={props.id}>{label}</label>
      <input
        id={props.id}
        name={props.name}
        type={name === "email" ? "email" : "password"}
        value={props.value}
        aria-invalid={props.invalid}
        aria-describedby={props.errorId}
        onChange={(event) => props.onChange(event.target.value)}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        ref={props.ref}
      />
      {props.error === undefined ? null : (
        <p id={props.errorId}>{messages[props.error.code] ?? props.error.code}</p>
      )}
    </>
  );
};
```

- `useForm(Class, dependencies?)` makes a form on the first render and
  disposes it when the component unmounts; StrictMode's remount keeps it.
  A render whose `Class` or dependencies differ makes a new form with them and
  disposes the old one, so the form never reads stale dependencies; the
  input typed into the old form is gone. Dependencies are the same when
  each argument is `Object.is` the old one, or is a plain object with the
  same keys and `Object.is` values, so `useForm(Edit, { product, api })`
  written in the render keeps its form. The realm is the first render's.
  `<Activity mode="hidden">` removes effects, so hiding disposes the form
  and showing makes a new, empty one; a form that outlives a hide is made
  above the `Activity` and handed down with `FormProvider`.
- `FormProvider` and `useFormContext(Class)` hand a form down; the lookup
  passes over providers of other classes.
- `useField(field)` answers `Form.bind`'s props and rerenders once per
  change of that field, never for another: a 50-row list renders one row
  per keystroke.
- `usePartState(part)` answers the part's flags as one snapshot
  (`isValid`, `isDirty`, `isTouched`, `isFocused`, `isEmpty`, `isDisabled`,
  `isIncluded`, `isValidating`, `isSubmitting`, `isBusy`, `submitCount`)
  and rerenders only when one changes. One flag alone is
  `useValue(part.$isBusy)`.
- `useSubmit(form, run)` answers a stable handler for `<form onSubmit>`
  (it prevents the browser's submit) and for `<form action>`, where
  `useFormStatus().pending` stays true until it settles. Its promise
  resolves when `run` succeeds, when the form has issues (they show on the
  form), when another submit holds the form, on `Form.dispose`, and when
  `run` fails with a typed error, which `$submitOutcome` records for the
  view. It rejects only when `run` dies, with the defect, so an error
  boundary sees a bug.

## Answers

| Call | Answers |
| --- | --- |
| `Form.field(schema, { optional?, normalize?, empty?, debounce?, show? }?)` | A field declaration. `empty` is what `clear` writes, the first baseline by default. |
| `Form.group({ dependencies?, fields, optional?, schema?, show? })` | A group declaration its holder states, under `fields` in its entry. |
| `Form.group(declaration, (group) => entries)` | A group declaration that states its own parts; `group` is `{ realm, fields, dependencies }`. |
| `Form.dependencies<D>()` | A value carrying the type `D`, for a form's or a group's `dependencies`. |
| `Form.NumberInput`, `Form.DateInput` | Schemas from a text box's string to a number and to a `Date`. |
| `Form.list(item, { optional?, key?, schema?, show? }?)` | A list declaration of parts made from `item`, a field or a group with a state function. |
| `Form.Class({ name, dependencies?, fields, schema?, show? })` | A form class. Its body states every part with `Form.state`. `make(realm, dependencies)` or `new` makes a form; one with no `dependencies` takes `make(realm)`. |
| `Form.state(this, entries)` | The body's `state` member: writes each part's entry in one update and answers the entries, so `form.state.price.$issues` reads a part's own answer. |
| `Form.checkEffect(field, (output) => Effect<Issues>, { debounce? })` | A computed value of issues, placed as that field's `$issues`. |
| `form.submit(run)` | `Effect<A, FormInvalidError \| FormSubmittingError \| E, R>`: holds the form, counts, reveals, and answers what `run` answers. |
| `form.submit()` | `Effect<Output, FormInvalidError \| FormSubmittingError>`: counts, reveals, and answers the decoded value; holds nothing. |
| `form.$submitOutcome` | `Computed<SubmitOutcome \| undefined>`: how the last `submit(run)` ended. |
| `SubmitOutcome<A, E>` | `Success { value } \| Invalid \| Failure { error } \| Defect { defect } \| Interrupted`. |
| `Form.dispose(form)`, `Form.status(form)` | Interrupts the form's runs; `"open"` or `"disposed"`. |
| `part.at(path)` | The part at `path` below this one, or `undefined`. |
| `form.reject(issues, { reset?, focus? })` | Places a rejection's issues, resets the parts named, and moves focus. |
| `part.reveal()` | `Effect<Output, FormInvalidError>`: validates, shows, and focuses this part alone, such as a step of a wizard. |
| `part.validate()` | `Effect<void>`: runs effectful decoding now and waits. |
| `part.change(value)`, `reset(initial?, { keepDirty? })`, `clear()` | Writes the input. A group takes a partial record; a list the whole array. `reset(record)` resets every part of the group; a key left out returns to its baseline. One part alone: `fields.<name>.reset(value)`. |
| `part.reject(code \| issue \| issues)`, `clearIssues()` | Places issues at this part or by path below it; drops them. |
| `part.encode(output)` | The input that decodes to `output`. `encode` leaves out a field whose entry holds `$initial`, because its baseline is that computed value; a list with no item held encodes every key (open). |
| `list.add(initial)`, `insert(index, initial)`, `remove(key)`, `move(from, to)`, `swap(a, b)` | Changes a list; `add` and `insert` answer the new item's key. A group item's `initial` is optional and starts where its state function starts it. |
| `Form.bind(read, field)` | `{ name, id, errorId, invalid, value, disabled, error, onChange, onFocus, onBlur, ref }`. |

Every part reads: `$value`, `$initial`, `$decoded`, `$output`, `$issues`,
`$issue`, `$error`, `$isErrorShown`, `$isValid`, `$isDirty`, `$dirtyPaths`,
`$isTouched`, `$isFocused`, `$changed`, `$isEmpty`, `$isDisabled`,
`$isIncluded`, `$isValidating`, `$isSubmitting`, `$isBusy`, `$submitCount`,
`$errors`, `$dirtyDecoded`, and `$path`. A list adds `$items`, each
`{ key, part }`, with a key that stays with its item through moves.

## Errors

| Error | Code | Answers |
| --- | --- | --- |
| `sorus-form: a schema failed at <path> with no issue code (...)` | `sorus-form/issue-without-code` | Sent to `onError`: a check with no `issue` annotation, no code from its filter, and no Effect id. The issue is stored as `sorus-form/unknown`. |
| `sorus-form: the form "<name>" was made with no state; ...` | `sorus-form/state-missing` | `make` of a class whose body has no `readonly state = Form.state(this, { ... })`; also a kit member read before the state ran, `Form.state` given anything but a form, and `Form.list` given a group with no state function. |
| `sorus-form: Form.state ran twice for one form; ...` | `sorus-form/state-twice` | A second `Form.state` for one form. |
| `sorus-form: <entry> leaves out "<key>"; every part has an entry, ...` | `sorus-form/state-incomplete` | An entry left out; a field with neither `initial` nor `$initial`; an optional part with no `$isIncluded`; a group stated by its holder with no `fields`; a list with no `initial`; a list of fields given an item with no input. |
| `sorus-form: <entry> states "<key>", which the group does not declare` | `sorus-form/unknown-part` | An entry, a self-stating group's `initial`, a group's `change`, or `reject`'s `reset` naming a part the group does not declare. |
| `sorus-form: <entry> holds "<key>"; a <kind>'s entry takes ...` | `sorus-form/unknown-key` | A key an entry does not take (`$initial` on a group or a list, `fields` on a self-stating group), an option a declaration call does not take (`initial` among them), or a second argument to `Form.Class`. |
| `sorus-form: <entry> holds both initial and $initial; a field starts from one` | `sorus-form/initial-derived` | Both start keys; also a value given to a field whose entry holds `$initial` by `reset`, a group's or list's record, or a self-stating group's `initial`. |
| `sorus-form: <entry> gives <key> <value>; a $ key takes a computed value, ...` | `sorus-form/not-observable` | A `$` key given a function or a plain value. |
| `sorus-form: <entry> holds $isIncluded, and the part is not declared optional; ...` | `sorus-form/is-included-not-optional` | `$isIncluded` on a part declared without `optional: true`. |
| `sorus-form: an entry's $issues answered <value>; ...` | `sorus-form/issues-not-array` | An entry's `$issues`, or a `Form.checkEffect` run, answering anything but an array, thrown when the part's issues are read. |
| `sorus-form: a Form.checkEffect was not placed as the $issues of its own field's entry; ...` | `sorus-form/check-effect-unplaced` | `Form.checkEffect` made after the field's state, placed under another field, or never placed. |
| `sorus-form: <entry> holds normalize, and the part is a <kind>; only a field normalizes its input` | `sorus-form/normalize-not-field` | `normalize` in a group's or a list's entry. |
| `sorus-form: insert got index <n>, outside a list of <length> items` | `sorus-form/index-out-of-range` | `insert`, `move`, or `swap` with an index outside the list. |
| `sorus-form: remove got key <key>, which names no item of the list` | `sorus-form/unknown-item` | `remove` with a key no item holds. |
| `sorus-form: the form has <n> issues: ...` | `_tag` `FormInvalidError` | `submit` or `reveal` found issues; `issues` holds each, with its path. |
| `sorus-form: a submit is already running; $isSubmitting reads true until it ends` | `_tag` `FormSubmittingError` | A submit while `submit(run)` holds the form. It counts nothing. |
| `sorus-form-react: useFormContext(<Class>) found no FormProvider above with a form of that class` | `sorus-form-react/no-form` | `useFormContext` with no provider of that class above it. |

Kit codes stored as issues, never thrown: `sorus-form/required`,
`sorus-form/number`, and `sorus-form/date` (the inputs),
`sorus-form/type`, `sorus-form/literal`, `sorus-form/missing`,
`sorus-form/unexpected-key`, and `sorus-form/unknown`.
