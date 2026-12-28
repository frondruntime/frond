# Error messages

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/errors.md.

Sections: Rules, Answers, With Effect, See also.

This page lists every message Sorus and `@frondruntime/sorus-effect` throw or
log, grouped by the call that causes it, with its `_tag` or `code`, the
cause, and the fix. It holds no samples: each group names the page whose
samples make the calls, so a case is shown once.
[Errors and debugging](errors.md) covers where an error goes and
how to find why a value recomputed.

## Rules

- Every error Sorus throws is a `SorusError`, branded with the key
  `"~sorus/Error"`, and carries a literal `_tag` equal to its class name.
  Match it with `isSorusError(error)` or `isSorusError(error, tag)`, which
  narrows to the class, never with `instanceof`: two copies of Sorus in one
  application each have their own classes, and `instanceof` fails across
  them.
- A condition code handles has its own class: `StageConflictError`,
  `StageClosedError`, `ValueRejectedError`, and sorus-effect's
  `DecodeError`. Misuse, a bug in the caller, is one `SorusUsageError`
  whose `code` names it, in the Code column below. A minor version may add
  a code, so `code` is typed open: a `switch` over it keeps a `default`.
- Match on `_tag` and `code`, never on the message: messages name the calls
  of the current API and change with it.
- `toJSON` gives `_tag`, `name`, `message`, and the class's own fields, so a
  structured logger records them. `StageConflictError` leaves out
  `observables`, which hold realms.
- Every message starts with `sorus: `, except the test realm's
  ([Testing](testing.md)).
- A part in angle brackets is filled in. `<name>` is the value's `{ name }`.
  Without one, a `read`, a `write`, or a stage message prints `$observable`;
  a cycle or a write while computing prints `a derived value`, and
  `sorus/depth-rebuilt` prints `a computed value`.
- A `read` or a `write` message puts the name in quotes, such as
  `read("count")`.

## Answers

### Reading and writing

The calls are on [Updates](https://sorus.frondruntime.dev/docs/state/updates.md) and [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: read(<name>) runs outside a place. ...` | `sorus/read-outside-place` | A `read` used outside every place of its realm, such as one kept in a closure. Pass `read` down instead. |
| `sorus: read.row($collection, key) runs outside a place. ...` | `sorus/read-outside-place` | The same, for `read.row`. |
| `sorus: write inside Realm.update` | `sorus/write-outside-update` | A `write` kept past its update. |
| `sorus: Source.peek runs where reads are tracked, ...` | `sorus/peek-while-tracking` | `Source.peek` inside a computed value, a watch's select, or an autorun, where the result would go stale. Read with that place's `read`. |
| `sorus: Source.peek runs inside a stage recipe, ...` | `sorus/peek-in-recipe` | `Source.peek` inside a stage recipe, where it would read the value from before the stage. Read through the recipe's own `read`. |
| `sorus: <verb>(<name>) is handed an observable of another realm. ...` | `sorus/foreign-realm` | A `read` or a `write` of one realm given what another realm made. `<verb>` is `read`, `read.row`, `write`, `write.modify`, `write.upsert`, `write.remove`, `write.replaceAll`, or `write.changed`. A realm made with `Realm.make({ name })` is named in the message, such as `(realm "inbox", not "app")`. Build each observable from the realm that reads it. |
| `sorus: Realm.watch needs a selector, a box, or a computed value` | `sorus/not-made-by-sorus` | The second argument must be a selector or a Sorus value. An atom carries no value. |
| `sorus: <call> needs a box, a computed value, or an atom` | `sorus/not-made-by-sorus` | `Source.onObserved`, `Source.observe`, or `Source.inspect` given a value Sorus did not make. |
| `sorus: expected a box, a computed value, or an atom` | `sorus/not-made-by-sorus` | `useValues`, `Source.peek`, or `Program.changes` given a value Sorus did not make. |

### Updates

The calls are on [Updates](https://sorus.frondruntime.dev/docs/state/updates.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: Realm.update cannot run in a computed value; ...` | `sorus/update-in-derivation` | An update inside a computed value or a computed function's value. Write from an event, a watch's effect, or an autorun. `Collection.onRowChange` or `Realm.onUpdate` called there says its own name in place of `Realm.update`. |
| `sorus: Realm.update cannot run in a watch's select or a selector; ...` | `sorus/update-in-derivation` | An update inside a watch's select or a `useSelect` function. Write from an event, a watch's effect, or an autorun. `Collection.onRowChange` or `Realm.onUpdate` called there says its own name in place of `Realm.update`. |
| `sorus: Realm.update recipes are synchronous; await outside, then Realm.update` | `sorus/async-recipe` | A recipe that returned a promise. The update is undone. Await outside, then update. |
| `sorus: a Realm.update recipe returns nothing` | `sorus/recipe-returns-value` | A recipe that returned a value other than `undefined` or a promise. The update is undone. |
| `sorus: <name> cannot write while it computes` | `sorus/write-while-computing` | A computed value that wrote, through a `write` kept from an update. |

### Stages

The calls are on [Stages](https://sorus.frondruntime.dev/docs/state/stages.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: <call> runs on a stage after it was <status>; ...` | `_tag` `StageClosedError` | A `StageClosedError`: a stage call after `Stage.apply` or `Stage.drop` closed it. `<call>` is `Stage.update`, `Stage.read`, `Stage.realmRead`, `Stage.apply`, or `Stage.make` of a child; a named stage reads `the stage "<name>"`. `Stage.status` and `Stage.inspect` remain callable outside a recipe after closing. `Stage.drop` on a closed stage does nothing. |
| `sorus: <names> changed since <stage> read <it or them>; nothing lands` | `_tag` `StageConflictError` | A `StageConflictError`: a stage opened with `{ conflicts: "fail" }` read or wrote a box or a collection that changed in the realm before it landed. `<stage>` is `the stage` or `the stage "<name>"`. `Stage.apply` throws it; on a visible stage it stops the stage at the update that moved the value, and `Stage.update` and `Stage.read` throw it too. `<names>` names each by its `{ name }`: an unnamed box is `<anonymous>`, an unnamed collection `a Collection.make`. The stage is dropped. Retry the work over the new values, or open the stage without the option to replay over them. |
| `sorus: <verb> of a stage runs after its recipe returned; ...` | `sorus/stage-handle-kept` | A `read` or a `write` a stage handed out, kept past its recipe. `<verb>` is `read`, `read.row`, `write`, `write.modify`, `write.upsert`, `write.remove`, `write.replaceAll`, or `write.changed`. |
| `sorus: <call> runs inside a stage recipe, ...` | `sorus/call-in-recipe` | A stage call, `Source.onObserved`, `Collection.onRowChange`, or `Realm.onUpdate` on the stage's realm inside a recipe, a `Stage.read` function, or a computed value the stage evaluates. Call it outside the recipe or evaluation. |
| `sorus: a stage recipe writes the realm, through Realm.update or a write kept from one; ...` | `sorus/realm-write-in-recipe` | A realm write inside a stage recipe, which would show at once and survive a drop. Write through the recipe's own `write`. Also a box's `equals` that updates while visible stages settle what they show; the stack reports it to `onError` and counts the values unequal. |
| `sorus: read(<name>) of the realm runs inside a stage recipe, ...` | `sorus/realm-read-in-recipe` | A `read` of the stage's realm, kept from another place, inside a recipe, a `Stage.read` function, or a computed value the stage evaluates, where it would skip the stage's values. `read.row` and `Realm.untracked` say so in its place. Read through the stage's `read`. |
| `sorus: <what> is made inside a stage recipe, ...` | `sorus/made-in-recipe` | A box, a computed value, a computed function, an atom, a collection, or a model made on the stage's realm inside a recipe, a `Stage.read` function, or a computed value the stage evaluates; replay would make it again. Make it outside and close over it. |
| `sorus: a stage recipe cannot observe or release while it computes` | `sorus/observe-while-computing` | A `Realm.watch`, a `Realm.autorun`, or a `Source.observe` started inside a stage recipe. |
| `sorus: <verb> runs in Stage.read, which writes nothing; write in Stage.update` | `sorus/stage-read-writes` | A write inside a `Stage.read` function, such as a `Collection.reconcile` merge. |
| `sorus: Stage.apply runs on a stage while a child stage of it is open; ...` | `sorus/stage-child-open` | A precondition failure: the stage stays open. Apply or drop the child first. |
| `sorus: conflicts is "replay" or "fail", not <value>` | `sorus/stage-conflicts-option` | `Stage.make` given another `conflicts` value, from code the types did not check. |
| `sorus: a child stage takes no conflicts option; ...` | `sorus/stage-conflicts-option` | `Stage.make(stage, { conflicts })`. The root stage's option covers what its children read. |
| `sorus: visible is true or false, not <value>` | `sorus/stage-visible-option` | `Stage.make` given another `visible` value, from code the types did not check. |
| `sorus: a child stage takes no visible option; ...` | `sorus/stage-visible-option` | `Stage.make(stage, { visible })`. A child is a savepoint that shows through its parent once applied; a second guess that must show at once is a second stage over the realm. |
| `sorus: Stage.scoped takes a guess or visible, not both: a stage is the guess or the answer` | `sorus/stage-visible-option` | `Stage.scoped` given both `guess` and `visible`, from code the types did not check: a stage is the guess or the answer. |
| `sorus: Stage.scoped takes a guess over a realm alone: a child stage is a savepoint and shows nothing` | `sorus/stage-visible-option` | `Stage.scoped(stage, section, { guess })`, from code the types did not check: a child stage is a savepoint and shows nothing. |
| A visible stage's kept error | as thrown | `Stage.update`, `Stage.read`, or `Stage.apply` on a visible stage that stopped: the error that stopped it, a `StageConflictError` or its recipe's own throw. `Stage.apply` also drops it. `Stage.inspect(stage).failure` holds it. |
| `sorus: <name> is read while a stage evaluates it (cycle)` | `sorus/cycle` | A computed value that reads itself, read through a stage. |
| `sorus: Stage.update cannot run in a computed value; ...` | `sorus/update-in-derivation` | As for `Realm.update`, with `Stage.update` or `Stage.apply` in its place, and the same for a watch's select or a selector. This precondition failure leaves the stage open. |
| `sorus: Stage.read cannot run in a computed value; ...` | `sorus/update-in-derivation` | `Stage.read` or `Stage.realmRead` in a computed value, a watch's select, or a selector: a stage's reads are not tracked, so the derivation would go stale. |
| `sorus: Stage.update recipes are synchronous; await outside, then Stage.update` | `sorus/async-recipe` | A `Stage.update` recipe that returned a promise. Its writes to the stage are undone. |
| `sorus: a Stage.update recipe returns nothing` | `sorus/recipe-returns-value` | A `Stage.update` recipe that returned a value other than `undefined` or a promise. |

### Drafts

`write.modify` is on [Updates](https://sorus.frondruntime.dev/docs/state/updates.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: write.modify drafts arrays and plain objects; ...` | `sorus/modify-not-draftable` | `write.modify` on a box holding another kind of value. Write it whole with `write($box, value)`. |
| `sorus: a modify recipe returns nothing; write through the draft` | `sorus/recipe-returns-value` | A `write.modify` recipe that returned a value. |
| `sorus: a write.modify recipe changed a value it does not draft, ...` | `sorus/modify-in-place` | A recipe that assigned, added, or deleted a key of an object the draft holds but does not copy, such as a class instance or an object inside one: `draft.person.name = "x"`. The object gets its keys back and the update is undone. Assign a new object at its key: `draft.person = new Person({ ...draft.person, name: "x" })`. |
| `sorus: a draft is used after its recipe returned` | `sorus/draft-kept` | A draft kept past its recipe. |
| `sorus: write.modify left an object it wrote under two keys; ...` | `sorus/draft-at-two-keys` | A recipe wrote a draft and left it at a second key, inside itself, or inside an object the recipe placed at two keys, such as `draft.history.push(draft.present)` followed by a write to `draft.present`. The update is undone. Refer to the object by a key, or read a snapshot with `read($box)` before the write. |
| `sorus: write.modify was given a draft another recipe wrote; ...` | `sorus/draft-of-another-recipe` | An outer `write.modify`'s draft, written, assigned inside an inner `write.modify`. The outer recipe can still change it after the inner box's check, so a copy would hide that write. The update is undone. Read the value with `read($box)`, or write the inner box from the outer recipe. |
| `sorus: a checked box was given a draft of an open write.modify; ...` | `sorus/draft-in-write` | A `Box.schema` or `Model.boxField` written with a draft of a `write.modify` still running, or a value holding one, such as `write($checked, draft.child)` inside another box's recipe. The recipe can change the draft after the check accepts it. The update is undone. Write the box inside the recipe with `write.modify`, or pass a value read with `read($box)`. |
| `sorus: a draft does not take defineProperty; assign instead` | `sorus/draft-unsupported` | `Object.defineProperty` on a draft. |
| `sorus: a draft cannot change its prototype` | `sorus/draft-unsupported` | `Object.setPrototypeOf` on a draft. |

### Declaring

The calls are on [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: a name is a non-empty string` | `sorus/empty-name` | `{ name: "" }`, `Realm.update`'s included. |
| `sorus: Box.make takes a value, not a schema; ...` | `sorus/box-takes-schema` | `Box.make` given an Effect schema. A box that checks a schema is `Box.schema` from `@frondruntime/sorus-effect`. |

### Computed values and watchers

The calls are on [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) and [Reacting](https://sorus.frondruntime.dev/docs/state/reacting.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: <name> is read while it computes (cycle)` | `sorus/cycle` | A computed value that reads itself, directly or through others. |
| `sorus: <name> stopped past depth 256 and ran again more than 64 times in one read, as one that makes a new chain of computed values each time it computes does; ...` | `sorus/depth-rebuilt` | A computed value whose read stopped past depth 256 and ran again more than 64 times in one read. A read past depth 256 waits while the value it stopped at computes, then the outer compute runs again; one that makes a new chain on every run never reaches the value computed for it. A compute that makes and keeps one deep chain per run finishes in chains + 1 runs, so up to 63 kept chains read. Make the chain outside the computed value, or keep it between runs. |
| `sorus: <name> cannot observe or release while it computes` | `sorus/observe-while-computing` | A `Realm.watch`, a `Realm.autorun`, a `Source.observe`, or a release inside a computed value. |
| `sorus: watchers did not settle after 100 rounds` | `sorus/watchers-unsettled` | Sent to `onError`: watchers kept changing what they read, such as an autorun that writes what it reads on every run. Make the write settle. |
| `sorus: <name> ran 100 times in a row for its own writes; ...` | `sorus/watchers-unsettled` | Sent to `onError`: a scheduled watch or autorun whose every run writes what it read. It runs again at the next change from outside its own runs. Make the write settle. |
| `sorus: <name>'s scheduler called run inside an update, ...` | `sorus/scheduled-run-not-at-rest` | A scheduler's `run` called inside an update, a computed value, a watch's select, an autorun, or a stage recipe, where values are not settled. Call it from a frame, a timer, an event handler, or a watch's effect. |
| `sorus: <name> with { immediate: true } is made inside Realm.update, ...` | `sorus/watch-immediate-in-update` | A `Realm.watch` or `Program.watchScoped` with `{ immediate: true }` made inside an update, where its first effect would run before the update lands. Nothing is watched. Make the watch outside the update. |
| `sorus: Source.onObserved hooks did not settle after 100 passes` | `sorus/hooks-unsettled` | Sent to `onError`: hooks kept starting other hooks. The hooks still due wait for the next settle. |

### Collections

The calls are on [Collections](https://sorus.frondruntime.dev/docs/state/collections.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: the collection key <key> appears twice` | `sorus/repeated-key` | A [collection](https://sorus.frondruntime.dev/docs/state/collections.md)'s `write.replaceAll` given two rows of one key. Nothing is written. |
| `sorus: a collection row cannot be undefined` | `sorus/undefined-row` | A collection made, or a `write.upsert` or `write.replaceAll`, given an `undefined` row, even where the row schema accepts `undefined`: `row(key)` and `read.row` return `undefined` for a missing key, so an `undefined` row would read as no row. Nothing is written. |
| `sorus: reconcile: the key <key> appears twice` | `sorus/repeated-key` | `Collection.reconcile` given two items of one key in `next`. |
| `sorus: <verb> on the collection a Collection.onRowChange listener is reporting; ...` | `sorus/row-listener-reentrant` | A listener that wrote the collection it listens to. `<verb>` is `write.upsert`, `write.remove`, or `write.replaceAll`. The write fails and is undone. |
| `sorus: Collection.onRowChange on the collection a Collection.onRowChange listener is reporting` | `sorus/row-listener-reentrant` | A listener that added another listener to the collection it listens to. |
| `sorus: a Collection.onRowChange listener is synchronous and returns nothing` | `sorus/row-listener-returns-value` | A listener that returned a value, such as a promise. The write fails and is undone. |
| `sorus: Collection.onRowChange needs a collection made by Sorus` | `sorus/not-made-by-sorus` | `Collection.onRowChange` given a value Sorus did not make. |
| `sorus: retainedKeys takes a collection Sorus made` | `sorus/not-made-by-sorus` | `retainedKeys` from the testing entry given a value Sorus did not make. |

### Views

`<view>` is the call that made the [view](https://sorus.frondruntime.dev/docs/state/views.md), with its name when it has one: `View.ordered "timeline"`, or `View.ordered`.

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: <view> is disposed, so its <read> is no longer kept up to date` | `sorus/view-disposed` | Access to `size`, `totalSize`, `keys`, `range`, `group`, or `groups` through the view after `View.dispose` or `Realm.dispose`. Make a new view, or read the collection. A `size`, `totalSize`, `keys`, `range`, `group`, or `groups` computed value obtained before disposal does not throw and does not follow later row writes: `size`, `totalSize`, `keys`, and `range` read the last confirmed order, or, after a disposal inside an update or one at which a confirmed factory, comparator, or filter throws, the order and filter of the last row write: a comparator or filter changed since then, in that update or an earlier one, is not applied. |
| `sorus: <view>'s compare finds the rows of keys <a> and <b> equal, and keys that are not both strings, numbers, or bigints cannot break the tie; break it in compare` | `sorus/view-tie` | `View.ordered`'s comparator returned 0 for two rows whose keys have no order. The write fails and is undone. |
| `sorus: <view>'s compare returned <value>; it returns a negative number, zero, or a positive number` | `sorus/view-compare-result` | `View.ordered`'s comparator returned `NaN` or a non-number. The write fails and is undone. |
| `sorus: <view> did not find the row of key <key> where <callbacks> placed it; ...` | `sorus/view-out-of-step` | A view's callbacks answered differently for a row than when it was placed, or the row was changed after it was written. `<callbacks>` names `compare`, `filter`, `compare and filter`, `groupOf`, or `project`. The write fails and is undone. Make the callbacks a function of the row alone, and write a new row instead of changing one. |
| `sorus: <call> cannot start while <stage> holds writes to its collection; ...` | `sorus/view-staged-rows` | `View.ordered`, `View.grouped`, or `View.totals` made while an open hidden stage has written the collection; a visible stage does not count. `<stage>` is `a stage` or `the stage "<name>"`. Make the view before the stage writes the collection, or after it is applied or dropped. |
| `sorus: <view>.range takes whole numbers from 0, not <start> and <end>` | `sorus/view-range` | `range` given a negative, fractional, or non-finite rank. |
| `sorus: View.ordered needs a collection made by Sorus` | `sorus/not-made-by-sorus` | `View.ordered`, `View.grouped`, or `View.totals` given a value Sorus did not make; the message names the call. |
| `sorus: View.dispose needs a view made by Sorus` | `sorus/not-made-by-sorus` | `View.dispose` or `View.status` given a value Sorus did not make. |

A view is made where `Collection.onRowChange` can be called, and its creation throws what `Collection.onRowChange` throws there, naming the view's call: `sorus/update-in-derivation`, `sorus/call-in-recipe`, `sorus/row-listener-reentrant`, and `sorus/realm-disposed`.

### Snapshots

The calls are on [Snapshots](https://sorus.frondruntime.dev/docs/state/snapshots.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: read.snapshot at <path> finds <what>; a shape holds boxes, collections, Model.Schema instances, ...` | `sorus/snapshot-not-state` | A [snapshot](https://sorus.frondruntime.dev/docs/state/snapshots.md)'s shape holds a computed value, an atom, a `Model.Class` instance, or a plain value at `<path>`, or a collection holds a `Model.Class` row. Put the boxes a computed value reads in the shape, and a `Model.Class` instance's boxes by name. `write.restore` throws the same for its shape. |
| `sorus: read.snapshot at <path> reaches an object that holds it; a shape is a tree` | `sorus/snapshot-cycle` | A shape that holds itself. `write.restore` throws the same. |
| `sorus: write.restore at <path> takes <expected>, and the data holds <what>` | `sorus/restore-shape` | The data at `<path>` is not the shape's form: an object for an object, an array of the same length for an array, an array of rows for a collection, a model's data or an instance of its class for a `Model.Schema`. The restore's writes are undone. |
| `sorus: write.restore at <path> takes the shape's keys exactly; the data lacks "<key>", and the data adds "<key>"` | `sorus/restore-shape` | The data at `<path>` misses a key of the shape or adds one. Restore a smaller shape for a partial restore. |
| `sorus: write.restore at <path> cannot key a data row: the collection's keyOf throws on it; ...` | `sorus/restore-shape` | A collection whose `keyOf` calls a method of a `Model.Schema` row, which the row's data lacks. Key rows by a plain field, which the data holds under the same name. |
| `sorus: write.restore at <path> finds "<key>" of the <Class> held there different in the data; ...` | `sorus/restore-plain-field` | A plain field of a `Model.Schema` that the data, or an instance standing in for it, holds differently, or holds where the other leaves an optional field out. A plain field is never written after the model is made: restore into a model whose plain fields match, or make a new one with `Model.decode`. Also `Model.restore` for a decoded input whose plain field differs from the held instance's. |
| `sorus: write.restore at <path>[key <key>] adds a model row from plain data; a restore never makes a model. ...` | `sorus/restore-cannot-make-row` | A collection of `Model.Schema` rows that lacks `<key>`, given plain data for it. Pass the instance in the data, made with `Model.decode` or `make`, or decode the whole input with `Model.restore`. |

### Change stream

The calls are on [Change stream](https://sorus.frondruntime.dev/docs/state/changes.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: write.revert takes a record Realm.onUpdate handed out, and this is not one: ...` | `sorus/record-not-applicable` | `write.revert` or `write.replay` of an object `Realm.onUpdate` did not hand out: a copy such as `{ ...record, name: "undo" }`, or a record made by hand. The realm keeps beside each record which listeners its update had, and a copy loses it. Pass the record itself. Nothing is written. |
| `sorus: write.revert needs <box> to hold the record's after, and it changed since; ...` | `sorus/record-not-applicable` | `write.revert` of a record a box no longer holds the `after` of, by `Object.is`; `write.replay` reads `before`. The state moved since the record landed: a later update applied, or records reverted or replayed out of order. The check runs before the first write, so nothing is written. Apply records in the order they landed, and revert them newest first. `<box>` reads `the box "<name>"` for a named box, else `a box`. |
| `sorus: write.revert needs the row under <key> of <collection> to be the record's after, and it changed since; ...` | `sorus/record-not-applicable` | The same for a row the record changed: the row held under `<key>` is not the record's `after` (`before` for `write.replay`), by `Object.is`, absent counted as `undefined`. Nothing is written. |
| `sorus: write.revert needs the key order of <collection> to be the record's after, and it changed since; ...` | `sorus/record-not-applicable` | The same for a key order the record moved, compared key by key. Nothing is written. |
| `sorus: write.revert cannot apply a record whose update added a Collection.onRowChange listener to <collection>: ...` | `sorus/record-not-applicable` | A record of a `Realm.update` inside which `Collection.onRowChange` added a listener, whether or not the update changed rows. The record holds what the new listener wrote as it heard the rows held, and its `before` holds that state from before the listener existed, so restoring it leaves a running listener with state that does not match the rows. Add listeners at rest, outside an update: the record of that registration restores. A view is in no record and is never refused. `write.replay` throws the same. |
| `sorus: write.revert wrote the row under <key> of <collection>, and a Collection.onRowChange listener added after the record changed it as it heard the restore of another collection; ...` | `sorus/record-not-applicable` | `write.revert` or `write.replay` of a record that lists two or more collections, where a `Collection.onRowChange` listener added after the record, hearing a later collection's restore, wrote a row the record lists, or a key order it moved, in a collection restored before. Each collection is compared, by `Object.is`, with what its own restore left once all are written; writing it again would run its later listeners again, so the restore throws rather than land a value the record does not hold. Reads `the key order` for a moved order. Every write the call made is undone. Stop that listener before the restore, or apply the change with `Realm.update`. |
| `sorus: write.replay needs <collection> to hold the rows its Collection.onRowChange listener heard when it was added, and they changed since; ...` | `sorus/record-not-applicable` | `write.replay` or `write.revert` of the record a listener added at rest made, while the collection holds other rows or another key order than the ones that listener first heard. Apply records in the order they landed. Nothing is written. |
| `sorus: write.replay needs the row under <key> of <collection>, which neither the record nor the collection holds; ...` | `sorus/record-not-applicable` | A key the record's order needs that neither its rows nor the collection hold. The check above runs first, so a record applied in order never meets it. Every write the call made is undone. |

### Disposal

The calls are on [Realms](https://sorus.frondruntime.dev/docs/state/realms.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: <call> cannot start in the disposed realm; make a new realm` | `sorus/realm-disposed` | `Realm.update`, `Realm.watch`, `Realm.autorun`, `Source.observe`, `Source.onObserved`, `Computed.fromPromise`, `Collection.onRowChange`, `Realm.onUpdate`, `View.ordered`, `View.grouped`, `View.totals`, `Stage.make`, or a hook mounting, in a realm `Realm.dispose` disposed. `<call>` names the call, such as `Realm.update`, `a Realm.watch`, or `useValue`; a named realm reads `the disposed realm "<name>"`. Every call but `Realm.update` throws from the moment disposal begins, so a cleanup cannot start what would outlive it. Make a new realm; reads of the disposed one still return its last values. |
| `sorus: Realm.dispose runs while the realm is running ...` | `sorus/dispose-not-at-rest` | `Realm.dispose` inside an update, a computed value, a watch's select or effect, an autorun, `Realm.untracked`, a hook, a stage recipe, a row listener, or a `Realm.onUpdate` listener (the error goes to `onError`, as every listener error does). Nothing is stopped. Dispose from an event handler or a teardown, once the realm is at rest. |
| `sorus: <call> needs a realm made by Realm.make()` | `sorus/not-made-by-sorus` | `Realm.dispose`, `Realm.status`, or `Realm.onUpdate` given a value `Realm.make` did not make. |

### Testing

The calls are on [Testing](testing.md).

| Error | Code | Answers |
| --- | --- | --- |
| `The test realm is not at rest: <problems>.` | `sorus/test-realm-not-at-rest` | A `testRealm` disposed with a watch, an autorun, a `Source.observe`, a `Collection.onRowChange` listener, a view, a `Realm.onUpdate` listener, or a stage still running. The realm is disposed anyway, so the next use of it throws `sorus/realm-disposed`. Stop each in the test; a view made by the temporary instance of `Model.restore` cannot be ([Testing](testing.md)). |

### Internal

These guard Sorus's own packages; application code reaches them only
through a bug in Sorus. Report one with its stack.

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: <name> cannot track inside its own run`, `... cannot adopt inside its own run` | `sorus/reentrant-run` | A reaction that tracks inside its own run. |
| `sorus: endBatch needs a beginBatch before it` | `sorus/unbalanced-batch` | A batch ended twice. |
| `sorus: watch needs a cell or derived value from this graph` | `sorus/foreign-source` | A core watch needs a value from its own graph. |
| `sorus: Source.onObserved needs a source from this graph`, `sorus: onObservedNow needs a source from this graph, inside a batch` | `sorus/foreign-source` | A hook on another graph's source. |
| `sorus: Schema.Class no longer exposes its ast as a getter`, `sorus: Schema.Class no longer builds its instance in one transformation` | `sorus-effect/schema-class-changed` | An Effect version whose `Schema.Class` sorus-effect does not support. Effect is pinned at 4.1.0. |

### React

The hooks are on [Hooks](https://sorus.frondruntime.dev/docs/react/hooks.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: useRealm and useSelect need a RealmProvider above the component` | `sorus-react/no-provider` | `useRealm` or `useSelect` with no `RealmProvider` above. `useValue` and `useValues` need none. |
| `sorus: expected a realm made by Realm.make()` | `sorus-react/not-a-realm` | `useSelect` under a `RealmProvider` given something other than a realm. |
| `sorus: useValues takes observables of one realm` | `sorus-react/mixed-realms` | `useValues` given observables of two realms; named realms are named in the message. |

### Forms

The errors of `@frondruntime/sorus-form` and `@frondruntime/sorus-form-react`,
listed with their reasons on
[Forms](https://sorus.frondruntime.dev/docs/forms/forms#errors).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus-form: a schema failed at <path> with no issue code (...)` | `sorus-form/issue-without-code` | Sent to `onError`: a check with no `issue` annotation, no code from its filter, and no Effect id. The issue is stored as `sorus-form/unknown`. |
| `sorus-form: the form "<name>" was made with new; ...` | `sorus-form/made-by-new` | `new` on a form class; a form is made by `Class.make`. |
| `sorus-form: <part> has no start; ...` | `sorus-form/start-missing` | A field with no `initial`, no start from `make`, and no `$initial` rule; also a group item's such field in `add` or `insert`. |
| `sorus-form: make got a start for <part>, which the form does not declare` | `sorus-form/start-unknown-part` | A start keyed by a part the form or group does not declare; also a start that is not a record for a group, or not an array for a list. |
| `sorus-form: <part> got a start, and its rules give $initial; ...` | `sorus-form/start-twice` | A start from `make` for a field whose rules give `$initial`. |
| `sorus-form: a part's issues or flags were read before its form's rules ran; ...` | `sorus-form/rules-missing` | A kit member that reads rules (`$issues`, `$output`, `$isIncluded`, `$isDisabled`) read before `Form.rules` ran in the body. |
| `sorus-form: the form "<name>" got its rules twice; ...` | `sorus-form/rules-twice` | A second `Form.rules` for one form. |
| `sorus-form: Form.rules takes the form it rules, ...` | `sorus-form/rules-outside` | `Form.rules` given anything but a form, `this` in a class body. |
| `sorus-form: <entry> has no $isIncluded, and the part is declared optional: true; ...` | `sorus-form/rules-incomplete` | An optional part with no `$isIncluded`, at `Form.rules` or, for a form with no `rules` member, at `make`; also rules that are not a record. |
| `sorus-form: <entry> gives rules for "<key>", which the group does not declare; ...` | `sorus-form/rule-unknown-part` | A rules entry, from `Form.rules` or a group's rules function, for a part the group does not declare. |
| `sorus-form: <entry> holds initial; rules say nothing of where a part starts: ...` | `sorus-form/initial-in-rules` | `initial` in a rules entry. |
| `sorus-form: change names "<key>", which the group does not declare` | `sorus-form/unknown-part` | A group's `change`, or `reject`'s `reset`, naming a part the group does not declare. |
| `sorus-form: <entry> holds "<key>"; a <kind>'s entry takes ...` | `sorus-form/unknown-key` | A key an entry does not take (`$initial` on a group or a list, `fields` on a group with its own rules function), an option a declaration call does not take, a group's second argument that is not a function, or a second argument to `Form.Class`. |
| `sorus-form: reset got a new baseline for a field whose entry holds $initial; ...` | `sorus-form/initial-derived` | A value given by `reset`, or a group's or list's record, to a field whose rules give `$initial`. |
| `sorus-form: <entry> gives <key> <value>; a $ key takes a computed value, ...` | `sorus-form/not-observable` | A `$` key given a function or a plain value. |
| `sorus-form: <entry> holds $isIncluded, and the part is not declared optional; ...` | `sorus-form/is-included-not-optional` | `$isIncluded` on a part declared without `optional: true`. |
| `sorus-form: an entry's $issues answered <value>; ...` | `sorus-form/issues-not-array` | An entry's `$issues`, or a `Form.checkEffect` run, answering anything but an array, thrown when the part's issues are read. |
| `sorus-form: a Form.checkEffect was not placed as the $issues of its own field's entry; ...` | `sorus-form/check-effect-unplaced` | `Form.checkEffect` made after the field's rules ran, placed under another field, or never placed. |
| `sorus-form: <entry> holds normalize, and the part is a <kind>; only a field normalizes its input` | `sorus-form/normalize-not-field` | `normalize` in a group's or a list's entry. |
| `sorus-form: insert got index <n>, outside a list of <length> items` | `sorus-form/index-out-of-range` | `insert`, `move`, or `swap` with an index outside the list. |
| `sorus-form: remove got key <key>, which names no item of the list` | `sorus-form/unknown-item` | `remove` with a key no item holds. |
| `sorus-form: the form has <n> issues: ...` | `_tag` `FormInvalidError` | `submit` or `reveal` found the form holding issues, from its rules or a `reject` still standing, and no `run` ran; `issues` holds each, with its path. |
| `sorus-form: the submit was rejected with <n> issues: ...` | `_tag` `FormRejectedError` | `run` called `reject`, even with `[]`, then succeeded or failed with `FormInvalidError` or `FormRejectedError`; `issues` holds the form's issues, with their paths, and may be empty. |
| `sorus-form: a submit is already running; $isSubmitting reads true until it ends` | `_tag` `FormSubmittingError` | A submit while `submit(run)` holds the form. It counts nothing. |
| `sorus-form-react: useFormContext(<Class>) found no FormProvider above with a form of that class` | `sorus-form-react/no-form` | `useFormContext` with no provider of that class above it. |

### Machines

The errors of `@frondruntime/sorus-machine`, listed with their reasons on
[Machines](https://sorus.frondruntime.dev/docs/machines/machines#rules). Each is a `SorusUsageError`.

| Error | Code | Answers |
| --- | --- | --- |
| `sorus-machine: Machine.spec ...` | `sorus-machine/spec` | A spec with a key it does not take, a group that is not a plain object of tags, an empty `states` or `events`, a tag that is not an identifier, a field named `_tag` or not a schema, a reason given twice, or a call given anything but a spec from `Machine.spec`. |
| `sorus-machine: Machine.definition ...` | `sorus-machine/table` | A table missing a state, an event, or a cell, with an extra key, a cell not made by `Machine.handle`, `Machine.ignore`, or `Machine.reject`, a reason the spec does not declare, a handle cell with neither a state in `to` nor a command in `ignoreCommands`, a `to` that is not an object of states to command lists, a command listed twice for one state, or a `commands` field (`to` names each state's commands). |
| `sorus-machine: Machine.handle takes no commands ...` | `sorus-machine/table` | A `Machine.handle` call given a `commands` field, from code written before `to` named each state's commands. |
| `sorus-machine: Machine takes ...` | `sorus-machine/behavior` | A behavior missing a handler for a handle cell, holding one for an `ignore` or `reject` cell or an undeclared pair, or given a definition not made by `Machine.definition`. |
| `sorus-machine: the state does not match its schema: <issue>` | `sorus-machine/state-rejected` | A state at `make` or `transition`, or the state a handler moved to, that its schema refuses, an undeclared field included; for a handler's state the message reads `the state <State>.<Event> moved to does not match its schema`. |
| `sorus-machine: the event does not match its schema: <issue>` | `sorus-machine/event-rejected` | An event at `send` or `transition` that its schema refuses. |
| `sorus-machine: the command <Command> of <State>.<Event> does not match its schema: <issue>` | `sorus-machine/command-rejected` | A command a handler asked for that its schema refuses. |
| `sorus-machine: the handler of <State>.<Event> moved to "<State>", which its cell's to does not list` | `sorus-machine/undeclared-outcome` | A handler that moved to, asked for, or skipped or refused with something its cell does not list; also `asked for the command ...` and `returned ignore(...)`. |
| `sorus-machine: the handler of <State>.<Event> moved to <State> asking for [...]; its cell's to.<State> requires [...] first, in that order` | `sorus-machine/missing-command` | A move that left out a command its cell's `to` lists for that state, or asked for the listed ones out of order. Unlisted commands are `sorus-machine/undeclared-outcome`. |
| `sorus-machine: the handler of <State>.<Event> returns an outcome its kit built` | `sorus-machine/handler-result` | A handler that returned a value its kit did not build. |
| `sorus-machine: send runs inside a handler; ...` | `sorus-machine/send-in-send` | A `send` to any machine while a handler runs, in a `send` or a `transition`. Work goes in a command. |
| `sorus-machine: send runs outside a stage recipe; ...` | `sorus-machine/send-in-stage` | A `send` inside a `Stage.update` recipe of the machine's realm. A send beside an open stage, outside its recipe, lands at once and is not undone when the stage is dropped. |
| `sorus-machine: attach runs outside an update or a stage; ...` | `sorus-machine/attach-in-update` | `Machine.attach` or `Machine.attachScoped` inside an update or a stage recipe; the update could still roll back the commands it would hand over. |
| `sorus-machine: <State>.<Event> asked for <Commands> and no runner is attached` | `sorus-machine/no-runner` | A move with commands while no runner is attached. The update is undone. |
| `sorus-machine: attach takes a machine with no runner; ...` | `sorus-machine/runner-attached` | A second `attach` or `attachScoped` on one machine; `attachScoped` fails with it as a defect. |
| `sorus-machine: only send writes a machine, ...` | `sorus-machine/history-write` | The `cause` of a `ValueRejectedError`: a write to the machine's box from outside `send`, or a history write of a value the machine never held. |
| `sorus-machine: a stage cannot write a machine; ...` | `sorus-machine/history-write` | The `cause` of a `ValueRejectedError`: a write to the machine's box while a stage is open in its realm. |
| `sorus-machine: history writes back only a value whose update landed, ...` | `sorus-machine/history-write` | The `cause` of a `ValueRejectedError`: a write of a value from an update that rolled back. |
| `sorus-machine: history cannot write back the state <State>, which waits for a command's reply` | `sorus-machine/history-write` | The `cause` of a `ValueRejectedError`: a revert or replay to a state whose move asked for commands. |
| `sorus-machine: Machine.attachScoped takes a runner of run and onCrash` | `sorus-machine/runner` | `Machine.attachScoped` given a runner without both functions; it fails with it as a defect. |
| `sorus-machine: Machine.attachScoped runs in an open scope` | `sorus-machine/scope-closed` | `Machine.attachScoped` run in a scope already closed; it fails with it as a defect and leaves the pending commands for the next runner. |
| `sorus-machine: Machine.check ...` | `sorus-machine/check` | `Machine.check` given a definition `Machine.definition` did not make, options that are not a plain object, an `initial` or a `final` state the spec does not declare, an empty or repeated `final`, a `crashed` that is not a plain object, or a `crashed` key that is not a waiting state or value that is not a declared event. |
| `sorus-machine: <caller> takes a machine made by make` | `sorus-machine/not-a-machine` | `Machine.attach`, `Machine.attached`, or `Machine.attachScoped` given anything but a machine. |
| `sorus-machine: a machine is built by make, not new` | `sorus-machine/make` | `new` on a machine class. |

## With Effect

The calls are on [Schema-checked boxes](https://sorus.frondruntime.dev/docs/effect/boxes.md), [Classes](https://sorus.frondruntime.dev/docs/effect/classes.md), and [Programs](https://sorus.frondruntime.dev/docs/effect/programs.md).

| Error | Code | Answers |
| --- | --- | --- |
| `sorus: the box rejects this value: ...` | `_tag` `ValueRejectedError` | A write the schema refused: `reason` says why, and `cause` is the `Schema.SchemaError`. The update is undone. |
| `sorus: Todo.a and Todo.b both read "key"; rename one` | `sorus-effect/wire-key-twice` | Two fields under one wire key, thrown when the class is defined. |
| `sorus: Todo.realm reads "realm", ...` | `sorus-effect/field-named-realm` | A field whose wire key is `realm`, which the instance holds. Rename the field. |
| `sorus: Todo.__proto__ cannot hold a plain field, ...` | `sorus-effect/reserved-field-name` | A plain field named `__proto__`, whose value would be lost on decode because assignment sets the prototype. Rename the field, or declare it `$__proto__` as a box field. |
| `sorus: Todo.$done is named as a box; ...` | `sorus-effect/box-field-undeclared` | A `$` field that is not a `Model.boxField` or a `Model.collectionField`. |
| `sorus: Todo.done holds a box; name it $done` | `sorus-effect/box-field-unprefixed` | A `Model.boxField` or `Model.collectionField` without the `$`. |
| `sorus: Todo.<static> is not supported; ...` | `sorus-effect/unsupported-static` | A `Schema.Class` static a `Model.Schema` refuses, `extend`, `mapFields`, `makeOption`, or `makeEffect`. |
| `sorus: Todo.make takes the value of $done under "done", never a box under "$done"` | `sorus-effect/make-takes-wire-key` | `make` given a box. Pass the value under its wire key. |
| `sorus: a Todo field of another schema takes an instance; ...` | `sorus-effect/make-takes-instance` | Another schema's `make` given a plain object where a `Model.Schema` instance belongs. Build it with `Todo.make` or `Model.decode`. |
| `sorus: expected a realm made by Realm.make()` | `sorus-effect/not-a-realm` | `RealmService` provided with something other than a realm. |
| `sorus: the collection key <key> appears twice` | none: inside the `DecodeError` | Also a `Model.decode` of a [collection field](https://sorus.frondruntime.dev/docs/effect/collections.md) given two rows of one key, inside the `Schema.SchemaError`. |
| `sorus: a watch effect died`, `sorus: a stream into a value died`, `sorus: a program run while observed died` | none: logged | Logged at the error level, with the defect as its cause: a `Program.watchScoped` effect, a `Program.fromStream` stream, or a `Program.whileObserved` program died. The watch keeps running. A stream's value keeps its last element while observed and resets to `initial` when the last observer leaves. The next observation starts a stream or a program again. |
| `sorus: decode rejects the input: ...` | `_tag` `DecodeError` | `Model.decode` or `Model.restore` input that does not fit the schema; `Model.restore` writes nothing. `cause` is the `Schema.SchemaError`, and `issue` its issue. An Effect program that decodes with `Schema.decodeUnknownEffect` gets the `SchemaError` in its error channel instead. |

## See also

- [Errors and debugging](errors.md): which errors reach the caller, which go to `onError`, and `Source.inspect`.
- [Updates](https://sorus.frondruntime.dev/docs/state/updates.md): what an update undoes when it throws.
- [Collections](https://sorus.frondruntime.dev/docs/state/collections.md): the writes that report a repeated key.
- [Classes](https://sorus.frondruntime.dev/docs/effect/classes.md): the naming errors a `Model.Schema` throws when it is defined.
- [Testing](testing.md): what the test realm's dispose reports.
