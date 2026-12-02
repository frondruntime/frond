# @frondruntime/react

React bindings for Frond: `FrondProvider` hands a component tree its runtime, and `useNode`,
`useNodes`, `useNodeRead`, `useHandle`, `usePublish`, and `<Preload>` read nodes in components,
suspending while they load.

1.0 is in alpha under npm's `next` tag; a bare `@frondruntime/react` installs the 0.x line.

```bash
bun add @frondruntime/core@next @frondruntime/react@next \
  @frondruntime/sorus @frondruntime/sorus-effect @frondruntime/sorus-react effect react
```

`@frondruntime/core`, `@frondruntime/sorus`, `@frondruntime/sorus-react`, `effect` 4.x, and
`react` 19.2 or later are peer dependencies.

- Documentation: <https://frondruntime.dev/docs/react/react>
- The hooks' rules for a coding agent ship with core, at
  `node_modules/@frondruntime/core/AGENTS.md`.

MIT licensed.
