---
name: sorus-from-mobx
description: "Use when moving code from MobX to Sorus, or when MobX habits appear in Sorus code: observer, makeAutoObservable, action, computed getters, reaction, flow. Gives the Sorus call for each MobX one. For new code with no MobX in it use sorus-state."
---

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Moving from MobX to Sorus

Gives the Sorus call for each MobX one, and names the MobX habits that do not carry over.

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

### MobX habits that do not carry over

| MobX | Sorus |
| --- | --- |
| `observer(Component)` | `useValue($x)` for each value the component shows |
| `makeAutoObservable`, `@observable` | `$` fields: `Box.make(this.realm, ...)` in a `Model`, or `Model.boxField(schema)` in a `Model.Schema` |
| reading `store.x` | `read(store.$x)` in a place |
| `action`, `runInAction` | `Realm.update(realm, (read, write) => { ... })` |
| `store.x = value` | `write(store.$x, value)` in an update |
| a `computed` getter | `readonly $x = Computed.make(this.realm, (read) => ...)` |
| `reaction(select, effect)` | `Realm.watch(realm, (read) => ..., effect)` |
| `reaction(..., { fireImmediately: true })` | `Realm.watch(realm, select, effect, { immediate: true })`, outside an update |
| `autorun` | `Realm.autorun(realm, (read) => ...)` |
| `map.get(key)` in an action | `read.row($items, key)` in an update |
| pushing into an observable array | `write.modify($box, (draft) => { draft.push(item) })`, or a collection: `Collection.make(realm, { keyOf })`, or a `Model.collectionField` |
| `toJS` | not needed: values are plain data |

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [mobx.md](references/mobx.md) | Read when moving an app from MobX or choosing between the two. The chat's composer as a MobX store and as a Sorus model, when each fits, the Sorus call for each MobX one, and the habits that do not carry over. |

## Another skill applies

- `sorus-state`: new code with no MobX in it, and `Realm.watch` and `Realm.autorun` in detail.
- `sorus-react-components`: the hooks that replace `observer`.

`node_modules/@frondruntime/sorus/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every published Sorus package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
