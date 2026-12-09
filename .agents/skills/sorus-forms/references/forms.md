# Forms: Example, Rules

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/forms/forms.md, its sections "(introduction)", "Example", "Rules".

Sections: Example, Rules.

`@frondruntime/sorus-form` is a form kit on Sorus and Effect Schema. A form
is plain state in a realm: boxes for what the user did, and computed values
for everything derived from it, so every member is read with `read`. The
package imports Effect, and is an alpha on its own version line: it is
published under the `next` dist-tag, `@frondruntime/sorus-form@next`, and
any alpha may change its API.

## Example

A field is declared with a schema whose encoded side is the input, such as
the string in a text box. The form stores each
failure as an issue, `{ code, params }`, and never as text: a check's
`issue` annotation is the code, and the check's own numbers are the params.
Turning an issue into text is the renderer's, so a language switch
re-renders the text and changes no form state.

```ts
import { Realm } from "@frondruntime/sorus";
import { Schema } from "effect";

const realm = Realm.make();

const Email = Schema.String.check(
  Schema.isNonEmpty({ issue: "required" }),
  Schema.isPattern(/@/, { issue: "email" }),
);
const Password = Schema.String.check(Schema.isMinLength(8, { issue: "too_short" }));
```

`Form.Class(declaration)` declares a form: `name`, `dependencies:
Form.dependencies<D>()`, `fields`, and the optional `schema` and `show`. The
class body states every part in one member, `readonly state =
Form.state(this, { ... })`: one entry per part, no more and no fewer, or the
class does not compile. A field's entry says where it starts, `initial` (an
input) or `$initial` (a computed value), and what it reads from state:
`$issues`, `$isDisabled`, and, for a part declared `optional: true`,
`$isIncluded`, each a computed value, and `normalize`. A check across parts
reads the other parts' `$output`, the decoded value while the part is
included and its schemas accept the input, `undefined` otherwise. The
body's `this.fields`, `this.dependencies`, and `this.realm` are what an
entry reads.

```ts
import { Box, Computed } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { Schema } from "effect";

export class SignUp extends Form.Class({
  name: "sign-up",
  dependencies: Form.dependencies<{ readonly taken: Box<ReadonlySet<string>> }>(),
  fields: {
    email: Form.field(Email),
    password: Form.field(Password),
    confirm: Form.field(Schema.String),
  },
}) {
  // Every part has one entry: where it starts, and what it reads from state.
  readonly state = Form.state(this, {
    email: {
      initial: "",
      $issues: Computed.make(this.realm, (read) => {
        const email = read(this.fields.email.$output);
        return email !== undefined && read(this.dependencies.taken).has(email) ? ["taken"] : [];
      }),
    },
    password: { initial: "" },
    confirm: {
      initial: "",
      $issues: Computed.make(this.realm, (read) =>
        read(this.fields.confirm.$value) === read(this.fields.password.$value) ? [] : ["mismatch"],
      ),
    },
  });
}

const $taken = Box.make<ReadonlySet<string>>(realm, new Set(["ada@example.com"]));
const signUp = SignUp.make(realm, { taken: $taken });
```

`submit(run)` counts a submit, validates, shows every issue, focuses the
first, and runs `run` with the decoded value, or fails with
`FormInvalidError`. From validation to the end of `run`, `$isSubmitting`
reads true and another submit fails with `FormSubmittingError`, so a second
click starts nothing. The request is the application's Effect; the form
only holds itself around it, and records how it ended in `$submitOutcome`.

```ts
import { Effect } from "effect";

export const send = (account: { readonly email: string; readonly password: string }) =>
  Effect.succeed(account.email);

// $isSubmitting reads true until send ends, and a second submit meanwhile
// fails with FormSubmittingError.
const submitSignUp = signUp.submit(send).pipe(
  // The form already shows every issue and focused the first one.
  Effect.catchTag("FormInvalidError", () => Effect.succeed(undefined)),
);
```

`reject` answers a server's issues in one update: it resets the parts named,
places each issue where its path points, and moves focus.

```ts
const answerServer = (issues: ReadonlyArray<{ readonly field: string; readonly code: string }>) =>
  signUp.reject(
    issues.map(({ field, code }) => ({ path: [field], code, params: {} })),
    { reset: ["password", "confirm"] },
  );
```

`Form.bind(read, field)` reads a field into the props an input needs, with
an id built from the form's name and the field's path. In React,
`useField(field)` reads the same props (see React below).

```ts
import { type Read } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";

const emailProps = (read: Read) => Form.bind(read, signUp.fields.email);
// In a component, useField(signUp.fields.email) from sorus-form-react answers the same props.
// <input id={props.id} value={props.value} aria-invalid={props.invalid}
//   aria-describedby={props.errorId} onChange={(event) => props.onChange(event.target.value)}
//   onFocus={props.onFocus} onBlur={props.onBlur} ref={props.ref} />
```

Groups and lists nest at any depth. A group written inline is stated by its
holder, under `fields` in its entry, so its parts read the holder's body. A
group declared with a state function, `Form.group(declaration, (group) =>
({ ... }))`, states its own parts from `group.realm`, `group.fields`, and
`group.dependencies`, so it is used in several forms and is the item of a
list; its holder's entry takes `{}`, or a partial `initial`. A list's item
is a field or such a group, and its entry holds `initial`, the starting
items. A list's `key` matches items by value on `change` and `reset`, so a
matched item keeps its part.

```ts
import { Computed } from "@frondruntime/sorus";
import { Form } from "@frondruntime/sorus-form";
import { Schema } from "effect";

const Address = Form.group(
  {
    fields: {
      country: Form.field(Schema.Literals(["us", "fr"])),
      state: Form.field(Schema.String.check(Schema.isNonEmpty({ issue: "required" })), {
        optional: true,
      }),
    },
  },
  // A group that states its own parts reads only them, so it works in any form.
  ({ realm, fields }) => ({
    country: { initial: "us" },
    state: {
      initial: "",
      $isIncluded: Computed.make(realm, (read) => read(fields.country.$value) === "us"),
    },
  }),
);

class Checkout extends Form.Class({
  name: "checkout",
  fields: {
    shipping: Address,
    lines: Form.list(
      Form.group(
        {
          fields: {
            sku: Form.field(Schema.String),
            // Empty stores sorus-form/required, never 0; "abc" stores sorus-form/number.
            quantity: Form.field(Form.NumberInput),
          },
        },
        () => ({
          sku: { initial: "" },
          quantity: { initial: "1" },
        }),
      ),
      {
        key: (line) => line.sku,
        schema: (array) => array.check(Schema.isMinLength(1, { issue: "empty_cart" })),
      },
    ),
  },
}) {
  readonly state = Form.state(this, {
    shipping: {},
    lines: { initial: [] },
  });
}

const checkout = Checkout.make(realm);
checkout.fields.lines.add({ sku: "pen", quantity: "2" });
```

A field's `initial` is an input, written once, in `make`, as the baseline,
so the form starts not dirty. It is an input, not a decoded value, so it
keeps the text an application shows (a price at its scale, `"67000.00"`);
`this.fields.<name>.encode(value)` gives a decoded value's input. A saved
record is read once in the body, with `Source.peek` or one
`Realm.untracked` member above `state`, so a dependency changing later
never moves the baseline under the user: a refetch is a `reset`. A field
whose default follows other state takes `$initial` instead: its baseline,
and its value while the user has not changed it, follow that computed value
in the update that changes what it reads.

`encode` gives the input that decodes to a value the application already
has, through each part's schema. `encode` leaves out a field whose entry
holds `$initial`, because its baseline is that computed value, so
`form.reset(form.encode(saved))` lets that field follow it. A list encodes each value through the first item it holds; a list that
holds no item encodes every key, so a record naming a field its item's
state gives `$initial` throws `sorus-form/initial-derived` there (open). `reset`
with `{ keepDirty: true }` moves the baseline and keeps what the user
typed, for a record refetched while the form is open.

```ts
const editAddress = (saved: { readonly country: "us" | "fr"; readonly state?: string }) => {
  // encode gives the input that decodes to the saved value; reset makes it the baseline.
  checkout.fields.shipping.reset(checkout.fields.shipping.encode(saved));
};

const refetched = (saved: { readonly country: "us" | "fr"; readonly state?: string }) => {
  // Moves the baseline and keeps what the user has typed.
  checkout.fields.shipping.reset(checkout.fields.shipping.encode(saved), { keepDirty: true });
};
```

## Rules

- A part's schema is its validation, and each failure is stored as
  `{ code, params }`, never as text. The code is, first match: the check's
  `issue` annotation; the string a filter returns; the id of one of
  Effect's checks (`effect/schema/isMinLength`). The params are the check's
  `representation.payload`, so `isMinLength(8, { issue: "too_short" })`
  stores `{ code: "too_short", params: { minLength: 8 } }`. A failure no
  check names takes a kit code: `sorus-form/type`, `sorus-form/literal`
  (`{ values }`), `sorus-form/missing`, `sorus-form/unexpected-key`. A
  failure with no code at all is stored as `sorus-form/unknown` and
  reported to the realm's `onError` as `sorus-form/issue-without-code`, so
  the form still blocks and Effect's English text never enters it.
- Codes are typed once the application registers them, by augmenting
  `IssueCodes` with each code and its params (`NoParams` for none,
  `CheckParams["effect/schema/isMinLength"]` for a check's). From then on a
  code that is not registered fails to compile in an annotation, an
  entry's `$issues`, and `reject`, and a `switch` on `issue.code`
  narrows `issue.params`. Unregistered, a code is any string. One
  registration holds per TypeScript program, so a library of components
  on the kit cannot register codes of its own. A code in an array that a
  `Computed.make` answers inside `Form.state` is written `"taken" as
  const`: TypeScript widens it to `string` there, because it types the
  inner call before the form's state type is fixed.
- A code with params gets them from an Effect check or from an entry's
  `$issues` that answers `{ code, params }`. An `issue` annotation on a custom
  `makeFilter` compiles and stores `params: {}`, since a custom filter has
  no representation; that gap is open.
- Text is the renderer's. `$issue`, `$error`, `$issues`, `Form.bind`'s
  `error`, and a `FormInvalidError`'s `issues` hold issues; the kit has no
  catalog and no locale. A server's answer is mapped to registered codes
  before `reject`, and a reason the application does not know takes a code
  of its own, such as `server_rejected`, never the server's text.
- A number typed into a text box is `Form.NumberInput`, and a day from
  `<input type="date">` is `Form.DateInput`. Empty stores
  `sorus-form/required`; text that is not a finite number stores
  `sorus-form/number`; anything but an existing `YYYY-MM-DD` day stores
  `sorus-form/date`. Effect's `FiniteFromString` alone decodes `""` to `0`,
  and `NumberFromString` decodes `"abc"` to `NaN`, so either alone accepts
  an empty or a wrong box. A check goes after the input:
  `Form.NumberInput.check(Schema.isInt())`. A date decodes to UTC
  midnight; another format is the application's schema.
- `.abort()` on a required check stops the checks after it, so an empty
  email stores `required` alone, not `required` and the format's code.
- A field holds its input in a plain box, never a schema-checked box: input
  that does not decode yet is still the user's input.
- `$decoded` and `$output` answer the part's schemas alone. An entry's
  issue and one placed by `reject` show in `$issues` and `$isValid`, never in
  `$decoded`, so a value read as ready to send checks `$isValid` too, as
  `submit()` does; the
  playground's order ticket read `$decoded` alone and offered a request for a
  price outside the band.
- An entry's `$issues` is read only while the part's own schemas accept
  the input, so a check never sees a value its field refuses, and the
  schema's issue shows alone.
- Validity and visibility are separate. `$issues` and `$isValid` follow the
  input at once; `$error` is `$issue` while the show policy lets it through.
  `Form.defaultShow` shows an issue once the user leaves a field they
  edited, or a submit finds it, then follows the input live until fixed. A
  `show` on a field, a group, or a form replaces it for every part below;
  `showErrors(true | false)` forces it, and `showErrors()` hands back.
- `$isIncluded: false` excludes a part: it has no issues, decodes to
  nothing, and its key is left out of the group's record. Only a part
  declared `optional: true` takes `$isIncluded`, and it must: the key is
  optional in the decoded type, so the declaration and the type agree.
  `$isDisabled: true` keeps a part decoded and submitted, and read-only for
  the input. Both are inherited by every part below.
- `normalize` runs on every `change` of a field, untracked: a mask, a case,
  a cap on decimals. `Form.field(schema, { normalize: (input) => input })`
  is the field's own; an entry's `normalize: (read, input) => input`
  replaces it in that form and may read state.
- A group's or list's `schema` checks across its parts after each part
  decodes, and may `decodeTo` the shape the form hands on. An issue with a
  path lands on the part it names.
- An issue placed by `reject` clears on the next change at
  or below the part it landed on, on `clearIssues`, and on `reset`.
- `Form.checkEffect(field, run, { debounce? })` is a check that answers
  an Effect of issues, such as a request asking whether an email is taken,
  placed as that field's `$issues`. `run` takes the field's `$output`, and
  does not run while it reads `undefined`. Its run never starts in a read:
  it starts while the part's issues are observed, after `debounce`, even
  when the Effect would answer at once, and a newer input interrupts it.
  `$isValidating` reads true meanwhile, and observing `$isValidating` or
  `$isBusy` alone starts the run, so a button that reads `$isBusy` is
  enabled again once it answers. `$isValid` reads true until the check
  answers: a view that gates on validity reads `$isBusy` too, as `submit`
  waits for it. A run that fails, dies, or ends interrupted by itself
  stores `sorus-form/unknown` and goes to the realm's `onError`, so submit
  stops. Made for a field its state already stated, placed under another
  field, or never placed, it throws `sorus-form/check-effect-unplaced`.
- A group reads its own dependencies: `Form.group({ dependencies:
  Form.dependencies<{ catalog: Catalog }>(), fields }, (group) => ({ ...
  }))` types `group.dependencies` in its state function, and a form that
  nests it must give a `catalog`, or the form does not compile. A group
  with no `dependencies` reads none and fits any form.
- A part is stated when `Form.state` runs, in the class body. Before that
  its `$value` reads `undefined`, and a kit member (`$issues`, `$output`,
  `$isIncluded`, `$isDisabled`) throws `sorus-form/state-missing`, so a
  member of the body that reads a part when it is made comes after
  `state`. A computed value read later, as every entry's is, needs no
  order.
- An effectful schema runs only while its part's decoded value is observed,
  after `debounce`, and a newer input interrupts the run for an older one.
  The debounce applies to a run that suspends: an effect that answers
  synchronously, such as a cache hit, runs on every change.
  `validate()` skips the debounce and waits. A run that fails with
  something other than a schema issue goes to `onError`, and the part
  decodes to a failure with no issues, so submit stops.
- `validate()`, and so `submit()` and `reveal()`, wait for `$isValidating` to
  read false. Disposing the realm ends that wait interrupted, and so does
  calling any of them, `submit()` included, on a disposed realm: a disposed realm never validates
  again. A change inside a removed list item clears that item's own
  invalidation and stops there; the invalidations of the list and the form
  above stay, because the item is no longer part of them.
- A form holds its submitting state and how its last held submit ended,
  and nothing past it. `submit(run)` sets `$isSubmitting` on every part from
  validation to the end of `run`, however it ends; `$isBusy` is
  `$isSubmitting` or `$isValidating`, the flag a submit button reads. `submit()` with no
  `run` holds nothing, because the kit cannot see when a request outside it
  ends; it still fails while another submit holds the form. Loading a
  record, dependent options, autosave, progress, and retries are the
  application's, or the library that runs the request: each tracks its own
  status.
- `$submitOutcome`, on a form only, is how the last `submit(run)` ended:
  `Success` with `value`, `Invalid`, `Failure` with `error`, `Defect` with
  `defect`, or `Interrupted`, read from the `Exit` of `run`. A typed failure
  beside a defect is `Failure`. It is `undefined` before the first submit,
  during one, and after `submit()` or `reset()`; `reset(value, { keepDirty:
  true })` and a change keep it, so a view that hides "Saved" once the user
  types reads `$isDirty` beside it. The hold ends and the outcome lands in
  one update, so no reader sees the form released with no outcome. A
  disposed realm gets no write. The payloads are `unknown` on the member,
  because `run` is given at the call; `submit(run)` stays typed for its
  caller, and a view narrows `error` with `instanceof` or its `_tag`.
- A `run` that places issues with `reject`, on the form or any part of it,
  ends the submit `Invalid` and fails it with `FormInvalidError` holding
  the form's issues, whatever `run` answered: a refused sign-in is never a
  `Success` beside its issue. Place a rejection inside `run`; one placed
  after the submit, in a `tapError` around it, finds the submit ended
  `Failure`. An issue placed by anything during the hold belongs to the
  submit.
- The form reads only the Effect `Exit` of `run` and recognizes no other
  library's result by its shape: a library's error that carries a `_tag`
  of `Failed`, `Defect`, or `Interrupted` is a `Failure` like any other.
  A request library whose Effect puts its defects and interruptions in the
  error channel is unwrapped by the application before `run` answers.
- `$errors` is every issue below a part that shows now, each with its path,
  for an error summary. `part.at(path)` answers the part at a path relative
  to it, or `undefined`, so a summary focuses `form.at(issue.path)` at any
  depth.
- `$dirtyDecoded` is the decoded value of the dirty parts only, for a
  patch request, and `undefined` when nothing is dirty. A group without a
  schema of its own answers a record of its dirty included parts; a field,
  a list, and a group with a schema answer their whole decoded value,
  because a schema can reshape its output, so keys taken from its input
  would not match. It answers `undefined` while any included part below
  does not decode, clean or dirty, because it is read from the decoded
  value.
- `Form.dispose(form)` interrupts every waiting validation, every
  effectful run, and a submit's `run`, and no run starts again; later
  `submit`, `validate`, and `reveal` end interrupted. State stays readable
  and writable, so a read still decodes: a schema's synchronous part runs
  in the read as before, and only work that suspends is never started. A
  schema keeps its side effects behind the point where it suspends. Calling it twice does nothing more, and
  `Form.status(form)` answers `"open"` or `"disposed"`. Disposing the realm
  disposes its forms: a submit's `run` ends interrupted.
- A list item has no entry of its own: its group's state function states
  its parts, and a part inside it may be optional with `$isIncluded`. A
  list of fields takes each new item's input: `add(input)` and
  `insert(index, input)`.
