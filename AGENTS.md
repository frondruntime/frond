# AGENTS

This repository is Frond 1.0: the Frond node graph runtime rebuilt on Sorus. Frond 0.x stays on
MobX on branch `0.x`. Stack: Bun, TypeScript 7, Effect 4 (exact pin in
`package.json`), Biome 2, Sorus (exact pin), and React 19 for the adapter. The type check runs
TypeScript 7 through `@effect/tsgo`, which adds Effect's diagnostics as errors. TypeScript 6 stays
only in `apps/site`, whose `astro check` refuses 7.

This file is the only unconditional read. It holds the hard rules and the starting points the owner
settled.

## Starting points

- **Authoring is Effect-only.** Acquire, live, operations, and workflows are I/O and run as Effects.
  Quick synchronous state is Sorus: a node's result may hold Sorus boxes, written directly through
  `Realm.update`, outside Frond's lane. Frond's lane and its fences cover Frond's own writes, not
  those box writes, and each incarnation's acquire makes its own boxes.
- **The kernel is carried over.** `packages/core/src/kernel/` and
  `packages/core/src/interruption/interruptReason.ts`, with their tests, were copied from the
  earlier 1.0 build unchanged, then their rule citations were rewritten as reasons. The kernel is
  engine-free: a cell's value is `unknown`, and `biome.json` refuses an import of any Sorus
  package (`@frondruntime/sorus*`) or of React (`react`, `react-dom`) under `kernel/`.
- **Everything else is ported from spec**, not from code: `docs/guarantees.md` says what is built
  so far.
- **Packages keep their names** (`@frondruntime/core` and the rest), at a `1.0.0` prerelease
  version (`1.0.0-beta.2`), set up to publish under the `next` tag. Only the owner publishes, with
  `bun run npm:publish:alpha` from a terminal.

## Layout

- `packages/core/src/kernel/`: the pure cell state machine (`step`) and the scheduler.
- `packages/core/test/kernel/`: its tests.
- `packages/react/`: the React adapter, `@frondruntime/react`. Its tests render into happy-dom,
  which `packages/react/bunfig.toml` preloads, and Bun reads `bunfig.toml` from the directory it
  runs in, so they run from `packages/react`: `cd packages/react && bun --conditions=source test
  ./test`.
- `packages/devtools/` and `packages/hub/`: the dev-only devtools and the MCP hub it serves.
- `scripts/`: the dist build and the pack check, run by `bun run build` and `bun run verify:pack`.
- `apps/site`: the 1.0 site, a skeleton for now: `bun run site`. Its look, docs shell, and Markdown
  pipeline come from `@frondruntime/site-kit` (`frondruntime/site-kit`), pinned to a commit in
  `apps/site/package.json`; a change to them is made there, then the pin moves. Its pages are
  `docs/public`, one folder per section, synced in by `bun run --cwd apps/site sync`.
- `apps/playground`: a chat app on Frond, Effect RPC, and Sorus, written as an app would be, with a
  local chat server: `bun run playground`. The docs teach the patterns it uses. Its tests run in
  `bun run test`, against the server on a free port.
- `docs/guarantees.md`: what an app can count on in normal use, what is built, and the open
  questions.
- `docs/vocabulary.md`: one name per concept, and the rejected synonyms.
- `docs/decisions.md`: the owner's rulings in effect.
- `.biome/plugins/`: grit rules Biome runs over the source.
- `node_modules/effect/AGENTS.md`: Effect's own guide, shipped with the pinned version, with its
  topic guides in `node_modules/effect/ai-docs/`. Read it before writing Effect code, and search
  `node_modules/effect/src` for what it does not cover. It outranks any other Effect doc, skill,
  or memory, which may describe another version.
- `.agents/skills/` (also `.claude/skills/`): the rules by area. Load `frond-kernel` for
  `packages/core/src/kernel/` or `packages/core/src/runtime/`, `frond-effect` for Effect code in
  `packages/core/src/`, and `frond-testing` for `packages/core/test/`.
- `skills/frond-*`: the agent skills for applications on Frond, written by `bun run skills` from
  `packages/core/AGENTS.md`, `docs/public`, and `scripts/skills/manifest.ts`; never hand-edited.
  `.agents/skills/` links each one, so an agent writing app code here (`apps/playground`,
  `apps/site/src/docs-samples`) loads `frond-overview` first, then the task's skill. A change of
  the public API changes the hub or a page in the same commit, then `bun run skills`.
- `.agents/skills/sorus-*`: Sorus's own skills, installed from Sorus's repository and recorded in
  `skills-lock.json`. Load `sorus-overview` first for any code that uses Sorus, then the task's
  skill (`sorus-state`, `sorus-with-effect`, `sorus-react-components`,
  `sorus-stages-and-live-data`, `sorus-saving-and-history`, `sorus-testing-and-errors`,
  `sorus-from-mobx`, `sorus-forms`, `sorus-machines`). They are generated output: never hand-edit
  them. When Sorus's pin moves, the vendored Sorus skills move to the commit of the matching Sorus
  release tag in the same change: run `npx skills add frondruntime/sorus -s '*' -a claude-code -y`
  from the root, check that `skills-lock.json` names that commit, and commit the result with the
  bump.

## Setup

Sorus, sorus-effect, and sorus-react are installed from the registry at an exact version, so React
resolves to one copy across Frond, Sorus, and the tests:

```bash
bun install
```

A Sorus change reaches Frond as a Sorus release and a version bump here. The published packages
ship `src`, and TypeScript and `bun --conditions=source` resolve their `source` export condition,
so Sorus's `src` is read with no build.

## Hard rules

1. **Remote state is the owner's call.** Never push any branch or repository, open, edit, or merge a pull request,
   publish a package, or change anything else remote unless the owner asked for that exact action
   in this conversation. One approval covers one action.
2. **Bun only.** Run only scripts that exist in `package.json` today (`build`, `check`,
   `format`, `lint`, `playground`, `site`, `test`, `typecheck`, `verify:pack`,
   `publish:npm:dry-run`), plus
   `bun --conditions=source test <path>` for one file or directory. No npm, pnpm, yarn, or npx,
   except the one `npx skills add` command under Layout that refreshes Sorus's skills.
3. **Never invent** an import, export, path, package name, or command. Verify it in the workspace
   first, and a Sorus name in its shipped source,
   `packages/core/node_modules/@frondruntime/sorus/src` (or `../sorus` where that checkout exists).
4. **Conventional Commits.** Every title is `type(scope): subject`. Scopes: `core`, `react`,
   `devtools`, `hub`, `build`, `ci`, `docs`, `release`, `skills`.
5. **Stage by path.** Never `git add -A` or `git add .`. Never a bare `git stash`; the stash stack
   is shared with every checkout.
6. **American English.** No abbreviated names: `workflow`, never `wf`; `operation`, never `op`.
7. **Generated output is derived.** Never hand-edit `dist`, `bun.lock`, `node_modules`, or a
   `version` field.
8. **Never weaken a check** to make it pass: no disabled lint rule, loosened `tsconfig.base.json`,
   suppression the owner did not approve, deleted CI step, or skipped hook.
9. **Do not touch what you did not make.** Never revert, reformat, or stage changes you did not
   make, here or in `../sorus`. Report unrelated problems; do not fix them.
10. **Report faithfully.** State what ran, what passed, what failed, and what was not checked. A
    result counts only if it ran after the last relevant edit. Run `bun run check` on the last
    commit and put the result in the hand-back.
11. **No ruling or skill IDs in source.** A comment states the reason in place, so it reads
    without another page. The kernel's row labels (`R1` to `R57`, `P1`, `P2`) stay: they name a
    transition in the same source.

## How a change is made

A slice is one change the owner can judge from one summary.

1. **Plan** in the conversation: the goal as what a test will observe, every file the change
   touches, every value the workspace already defines that it reuses, and every open choice with
   the default you would take. Send the open choices to the owner in one batch and wait. A choice
   that turns up later takes the most conservative default, named in the commit body and the
   hand-back.
2. **Build** on a `slice/<name>` branch cut from `main` with `git worktree add`, and run
   `bun install` there. For a behavior change, write the failing test first. For a change under
   `packages/core/src/runtime/`, design from the kernel and the Effect source alone, and first add
   the operations and probes the seeded model test (`test/runtime/model.test.ts`) needs to reach
   the change. Commit locally.
3. **Gate.** Run `bun run check` once, in the slice's worktree, on the last commit.
4. **Review**, once per slice, for a diff under `packages/core/src/kernel/` or
   `packages/core/src/runtime/`, by a read-only reviewer that did not write the diff. The
   prompt names the diff, the guarantees and plan it touches, and the golden-path bullet of
   `docs/decisions.md`. It lists no misuse to try and asks for no "not checked" list. Each finding
   is four lines: the sentence it makes false, quoted with `path:line`; the repro, as one complete
   test using only normal-shaped code; its output, or "unrun"; which shape tests it passes. No
   fix. At most five findings, and at most three Edge lines of one sentence each, with no probe.

   The builder runs each unrun repro first: green is dropped, red is classified. The class of
   every finding goes in the hand-back. A Bug: the repro becomes a test, then the fix; a bug the
   model test missed becomes a model operation. A Silence: the most conservative default. An
   Edge: at most one doc sentence. The fix is not reviewed again.

   **Cost test.** Before writing a fix, state what it adds: states, flags, fences, branches, tests
   beyond the repro. A fix that deletes or unifies goes ahead. One that adds any of these goes to
   the owner unless it is the only fix for a Bug. A second fix to code this slice already fixed
   goes to the owner.
5. **Hand back.** Fast-forward `main` onto the slice branch, remove the worktree, and send the
   owner one message: what changed, the gate result, the defaults taken, open questions, and the
   commits pushed. Then stop.

**Fast lane.** A commit that changes only docs, comments, or tests is made on `main` directly,
once `bun run check` passes on it: no worktree and no review. Anything that changes behavior takes
every step.

## Sorus patches

Frond's work may need a change in Sorus. Sorus is its own repository with its own rules
(`../sorus/AGENTS.md`), and Frond layers on top of it, never the other way around.

- A Sorus change is committed in `../sorus`, under Sorus's rules, as its own commit with a reason
  that stands without Frond: Sorus keeps Frond's vocabulary (node, driver, lane, commit) out of its
  code and docs, and adds no API until a use needs it.
- The Frond commit that needs it names the Sorus commit by its hash in its body.
- Pushing or publishing Sorus is the owner's call, each time.

## Precedence and scope

- `docs/guarantees.md` sets the goal: what holds in normal use, with best effort beyond it. Then
  `docs/decisions.md`, then code merged on `main`.
- The open questions at the end of `docs/guarantees.md` are the owner's call; a slice that meets
  one asks.
- A question no rule or ruling answers goes to the owner with the default you would take. A default
  taken without asking goes in the commit body and the hand-back.

## Decisions

`docs/decisions.md` holds the owner's rulings in effect, by area. Record a ruling in the commit
that carries it out, as a bullet in its area with its reason in one sentence when the reason is not
obvious. A ruling that changes another is an edit of that bullet. A builder's default goes in the
commit body and becomes a ruling only if the owner keeps it.
