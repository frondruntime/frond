# Frond

Frond 1.0: the Frond node graph runtime rebuilt on [Sorus](https://github.com/frondruntime/sorus).
Frond 0.x stays on MobX on the `0.x` branch.

## Setup

Frond installs the published Sorus at an exact version, so there is nothing to clone or link:

```bash
bun install
bun run check
```

## Agent skills

The agent skills install into a project that uses Frond, from the public repository
([Agent skills](docs/public/start/skills.md) lists them):

```bash
npx skills add frondruntime/frond
```
