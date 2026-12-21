# @frondruntime/core

Frond's runtime: nodes that load, hold, and change an app's state, with their work written as
Effect and their state held in Sorus boxes. Every call is a member of `Frond`, and test runtimes
come from `@frondruntime/core/testing` as `Testing`.

1.0 is in beta under npm's `next` tag; a bare `@frondruntime/core` installs the 0.x line.

```bash
bun add @frondruntime/core@next @frondruntime/sorus@next @frondruntime/sorus-effect@next effect
```

`effect` 4.1 or a later 4.x, `@frondruntime/sorus`, and `@frondruntime/sorus-effect` are peer
dependencies, and the Sorus packages are pinned to the exact version this package lists.

- Documentation: <https://frondruntime.dev/docs/start>
- Rules for a coding agent ship in this package, at `node_modules/@frondruntime/core/AGENTS.md`.
- React hooks: `@frondruntime/react`. Devtools: `@frondruntime/devtools` and `@frondruntime/hub`.

MIT licensed.
