# @frondruntime/react

React bindings for Frond: `FrondProvider` hands a component tree its runtime, and `useNode`,
`useNodes`, `useNodeRead`, `useHandle`, `usePublish`, and `<Preload>` read nodes in components,
suspending while they load.

1.0 is in beta under npm's `next` tag; a bare `@frondruntime/react` installs the 0.x line.

```bash
bun add @frondruntime/core@next @frondruntime/react@next \
  @frondruntime/sorus@next @frondruntime/sorus-effect@next @frondruntime/sorus-react@next effect react
```

`@frondruntime/core`, `@frondruntime/sorus`, `@frondruntime/sorus-react`, `effect` 4.x, and
`react` 19.2 or later are peer dependencies.

- Documentation: <https://frondruntime.dev/docs/react/react>
- The hooks' rules for a coding agent ship with core, at
  `node_modules/@frondruntime/core/AGENTS.md`.

MIT licensed.
