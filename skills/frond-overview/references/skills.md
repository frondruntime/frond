# Agent skills

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/start/skills.md.

## Example

The agent skills are Frond's rules for an agent, split by task. The `skills`
command line (<https://skills.sh>) installs them into a project from the
public repository.

```bash
npx skills add frondruntime/frond
```

## Rules

- `frond-overview` loads first: it maps every call and names the skill for
  each task, so an agent loads one task's rules, not all of them.
- `node_modules/@frondruntime/core/AGENTS.md` wins where it and a skill
  differ: it ships with the installed version, and the skills install from the
  repository.
- Every `@frondruntime` package ships its TypeScript source, Sorus's too.
  Where a skill and the docs leave a question open, the agent reads
  `node_modules/@frondruntime/<package>/src`, whose comments give the reason
  for each choice.
- An agent without skills reads `/llms.txt`, which links each page's Markdown
  with its description, or `/llms-full.txt`, every page in one file.

## Skills

Each skill is built from `AGENTS.md` and these pages, and a test fails when a
skill differs from them.

| Skill | Loads for |
| --- | --- |
| `frond-overview` | any work with Frond, first: every call and the skill for each task |
| `frond-nodes` | node classes, keys, dependencies, params, and refresh |
| `frond-operations-and-workflows` | operations, live bodies, channels, validity, and workflows |
| `frond-failures-and-cleanup` | failures, outcomes, retry, timeouts, lifetime, and cleanup |
| `frond-react` | hooks, Suspense, and error boundaries |
| `frond-testing-and-tools` | test runtimes with fakes, reports, and events |
| `frond-hub` | the running app, seen and driven through the hub while building it and in end-to-end runs |

## See also

- [Start](start.md): install the packages, and the first node.
- [Why Frond](why.md): why the rules are what they are.
- [Developing with an agent](https://frondruntime.dev/docs/start/agent): the hub an agent reads a running app through.
- [Devtools](https://frondruntime.dev/docs/tools/devtools): every attach option and hub tool.
