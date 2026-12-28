# Vocabulary

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/reference/vocabulary.md.

Each term has one meaning, the one on its owner page, and every page uses
the same word for it. An agent that meets a word here writes the call in the
Term column, not a synonym from another library.

## Rules

- Use the term, not a rejected word: a rejected word names another
  library's call, so code written from it reaches for a call Sorus does not
  have.
- Name an observable with a leading `$` (`$messages`), so a read of one is
  visible in the code ([Start](https://sorus.frondruntime.dev/docs/start/index.md)).

## Answers

### State

| Term | Meaning | Owner |
| --- | --- | --- |
| realm, `Realm.make` | The container that holds every observable it makes, runs its updates, and is ended by `Realm.dispose`. There is no default realm. | [Realms](https://sorus.frondruntime.dev/docs/state/realms.md) |
| observable | A box, a computed value, an atom, or a collection: what `read` reads and a place subscribes to. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| box, `Box.make` | One value, written only inside an update. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| computed value, `Computed.make` | A cached value derived from what its function reads; it never writes. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| atom, `Atom.make` | State kept outside Sorus that tells Sorus when it changed, with `write.changed`. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| model, `Model.Class` | A class whose `$` fields are observables, written through methods that call `Realm.update`. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| collection, `Collection.make` | Rows by key, where a write to one row reruns only that row's readers. | [Collections](https://sorus.frondruntime.dev/docs/state/collections.md) |
| view, `View.ordered`, `View.grouped`, `View.totals` | Sorted, grouped, or totaled keys of a collection, kept up to date row by row. | [Views](https://sorus.frondruntime.dev/docs/state/views.md) |
| place | Where reads happen: a computed value, a watch's select, an autorun, `useSelect`, an update, or `Realm.untracked`. Each hands its function a `read`. | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| `read`, `write` | The functions a place hands out. `read($x)` answers the value; `write($box, value)` exists only inside an update or a stage's recipe. | [Updates](https://sorus.frondruntime.dev/docs/state/updates.md) |

### Changes

| Term | Meaning | Owner |
| --- | --- | --- |
| update, `Realm.update` | A synchronous recipe whose writes land together; a throw restores every box it wrote. | [Updates](https://sorus.frondruntime.dev/docs/state/updates.md) |
| recipe, `UpdateRecipe` | The `(read, write) => ...` function an update or a stage runs. | [Updates](https://sorus.frondruntime.dev/docs/state/updates.md) |
| stage, `Stage.make` | Writes held while async work runs, landed in one update by `Stage.apply` or discarded by `Stage.drop`. | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| apply, drop | Land a stage's writes, or discard them. | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| visible stage, `{ visible: true }` | A stage whose writes show over the confirmed values until it applies or drops: an optimistic write. | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| confirmed value | A value an update landed, as opposed to one a visible stage shows. | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| update record, `Realm.onUpdate` | What one update changed, as `before` and `after` values, for undo, redo, and replay. | [Change stream](https://sorus.frondruntime.dev/docs/state/changes.md) |
| snapshot, restore | Observables as plain data, and that data written back. | [Snapshots](https://sorus.frondruntime.dev/docs/state/snapshots.md) |

### Reacting

| Term | Meaning | Owner |
| --- | --- | --- |
| watch, `Realm.watch` | Runs its callback after an update when its select's value changed. | [Reacting](https://sorus.frondruntime.dev/docs/state/reacting.md) |
| autorun, `Realm.autorun` | Runs a function again whenever what it read changes. | [Reacting](https://sorus.frondruntime.dev/docs/state/reacting.md) |
| observed, `Source.onObserved` | An observable is observed while a tracked read, such as a hook's, holds it; `Source.onObserved` starts work with the first reader and stops it with the last. | [Lifecycles](https://sorus.frondruntime.dev/docs/state/lifecycles.md) |
| `SorusError`, `code` | The error every Sorus throw is, with a literal `_tag`; misuse carries a `code` such as `sorus/modify-not-draftable`. | [Error messages](https://sorus.frondruntime.dev/docs/reference/errors.md) |

## With Effect

| Term | Meaning | Owner |
| --- | --- | --- |
| schema box, `Box.schema` | A box that holds only values its Effect Schema accepts. | [Schema-checked boxes](https://sorus.frondruntime.dev/docs/effect/boxes.md) |
| schema model, `Model.Schema` | An Effect Schema class whose `$` fields are checked boxes or collections, decoded from wire data with `Model.decode`. | [Classes](https://sorus.frondruntime.dev/docs/effect/classes.md) |
| program, `Program.*` | An Effect that watches, streams, or observes state inside a scope. | [Programs](https://sorus.frondruntime.dev/docs/effect/programs.md) |

## Rejected terms

| Not | Use | Owner |
| --- | --- | --- |
| signal, observable value | box, or computed value | [Boxes and computed](https://sorus.frondruntime.dev/docs/state/boxes.md) |
| action, transaction, batch | update | [Updates](https://sorus.frondruntime.dev/docs/state/updates.md) |
| commit, for a stage | apply | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| optimistic update | visible stage | [Stages](https://sorus.frondruntime.dev/docs/state/stages.md) |
| reaction | watch | [Reacting](https://sorus.frondruntime.dev/docs/state/reacting.md) |
| store | realm, or model | [Realms](https://sorus.frondruntime.dev/docs/state/realms.md) |
| observer, for a component | a hook: `useValue`, `useSelect` | [Hooks](https://sorus.frondruntime.dev/docs/react/hooks.md) |

## See also

- [Coming from MobX](https://sorus.frondruntime.dev/docs/start/mobx.md): the Sorus call for each MobX one
- [Error messages](https://sorus.frondruntime.dev/docs/reference/errors.md): every message, its tag and its fix
