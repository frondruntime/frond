# Start

<!-- Generated in the Sorus repository (github.com/frondruntime/sorus) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/start/index.md.

Sections: Install, Example, Rules, Answers, See also.

## Install

Each package has the same name under every package manager.

```bash
bun add @frondruntime/sorus@next
# or npm install, pnpm add, yarn add
```

Every package installs with `@next`, the 1.0 beta's dist-tag. `latest`
names an older line, which the beta packages' peer ranges do not
accept.

`@frondruntime/sorus-react` adds React hooks, with React 19 or later as a peer
dependency. `@frondruntime/sorus-effect` adds Effect Schema, with `effect` 4.1
or a later 4.x as a peer dependency; `sorus` and `sorus-react` never import
it, so an application without Effect never installs it.
`@frondruntime/sorus-form` adds forms and `@frondruntime/sorus-machine` adds
closed state machines; both are built on Effect
([Forms](https://sorus.frondruntime.dev/docs/forms/forms.md), [Machines](https://sorus.frondruntime.dev/docs/machines/machines.md)).

```bash
bun add @frondruntime/sorus@next @frondruntime/sorus-react@next
bun add @frondruntime/sorus@next @frondruntime/sorus-effect@next effect
bun add @frondruntime/sorus@next @frondruntime/sorus-form@next effect
bun add @frondruntime/sorus@next @frondruntime/sorus-machine@next effect
```

The rules for an agent install as skills, one per task:
[Agent skills](https://sorus.frondruntime.dev/docs/start/skills.md).

## Example

The samples on these pages build one chat: rooms, messages that stream in
over a socket, a composer, and a message that shows as pending until the
server takes it. Its boxes hold the open room, the composer's fields, and the
socket's state.

```ts
import { Box } from "@frondruntime/sorus";
import { app } from "./realm.ts";

interface Composer {
  readonly text: string;
  readonly replyTo: string | null;
}

const $roomId = Box.make(app, "general", { name: "roomId" });
const $composer = Box.make<Composer>(app, { text: "", replyTo: null }, { name: "composer" });
const $connection = Box.make<"connecting" | "open" | "closed">(app, "connecting", {
  name: "connection",
});
```

An update writes the boxes; the throw undoes the first write.

```ts
import { Realm } from "@frondruntime/sorus";
import { app } from "./realm.ts";

const typeText = (text: string) => {
  Realm.update(app, (read, write) => {
    write($composer, { ...read($composer), text });
  });
};

const openRoom = (roomId: string) => {
  Realm.update(app, (_read, write) => {
    write($composer, { text: "", replyTo: null });
    // Throwing undoes the write above: the composer keeps its text.
    if (roomId === "") throw new Error("a room id is not blank");
    write($roomId, roomId);
  });
};
```

## Rules

- Name an observable with a leading `$`. Everything else is plain data, so a
  read of an observable is visible in the code.
- Read and write through the place that hands them out: `read` and `write`
  are not methods of an observable, so a misplaced one throws where it is made.
- Pass the realm to a call that makes something or opens an update, and the
  observable to a call about one: there is no default realm to fall back on.
- Import from `@frondruntime/sorus` and `@frondruntime/sorus-react` for
  Effect-free code, and from `@frondruntime/sorus-effect`, which re-exports
  every call of `sorus`, where a schema checks writes.

## Answers

| Call | Answers |
| --- | --- |
| `Realm.make()` | The realm that holds every observable it makes: [Realms](realms.md). |
| `Box.make(realm, initial)` | One value, written only in an update: [Boxes and computed](boxes.md). |
| `Computed.make(realm, (read) => ...)` | A cached value derived from what the function reads: [Boxes and computed](boxes.md). |
| `Realm.update(realm, (read, write) => ...)` | Runs the recipe atomically: [Updates](updates.md). |
| `useValue($x)` | The value of `$x`, rerendering when it changes: [Hooks](https://sorus.frondruntime.dev/docs/react/hooks.md). |

## See also

- [Why Sorus](https://sorus.frondruntime.dev/docs/start/why.md): the principles, their costs, and the packages.
- [Coming from MobX](https://sorus.frondruntime.dev/docs/start/mobx.md): the Sorus call for each MobX one.
- [Vocabulary](https://sorus.frondruntime.dev/docs/reference/vocabulary.md): one word per concept, and the rejected ones.
- [Realms](realms.md): where state lives and when it ends.
- [Boxes and computed](boxes.md): boxes, computed values, atoms, models.
- [Schema-checked boxes](https://sorus.frondruntime.dev/docs/effect/boxes.md): the same calls on Effect Schema.
