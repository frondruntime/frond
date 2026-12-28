---
name: frond-hub
description: "Use when building, changing, or end-to-end testing a running Frond app: set up the frond-hub MCP server, then after each change read its nodes, values, failure reports, events, and Sorus writes, and call its operations and workflows. For tests with fakes use frond-testing-and-tools."
---

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->

# Frond hub: seeing and driving the running app

Shows an agent the runtime it is changing: the hub set up once, the reads after each change, the actions a user would take, and the end-to-end runs it tells a screen problem from a state problem in.

## Every skill assumes

For an agent writing an application on Frond, a runtime of nodes that load,
hold, and change state, built on Effect and on Sorus (`@frondruntime/sorus`),
whose realm and boxes hold every value a node shows. Import the namespace
with `import { Frond } from "@frondruntime/core"`: every call of core is a
member of it, such as `Frond.Runtime.start` and `Frond.Key.structure`. Test
runtimes come from `@frondruntime/core/testing` as `Testing`, and the hooks
from `@frondruntime/react`. The full documentation is at
<https://frondruntime.dev/docs/start>; this page is what to keep in mind
while writing code.

1. **Start one runtime per host, with the host's Sorus realm.**
   `Frond.Runtime.start({ realm, closeTimeout })` once; every box a node
   makes belongs to that realm, so a box read through another realm throws.
   Make a result's boxes with `context.realm` in the acquire, and name each
   box or computed value in a result with a leading `$`, as `$messages`.
   A body reads the host only through a `Context.Reference` provided around
   `Frond.Runtime.start`; any other service, a `Context.Service` included,
   fails to compile: declare it as a `Context.Reference`. Its default,
   shared by every runtime in the process, holds no state: a stateless
   production value or a throw naming it.

2. **Every acquire, refresh, and operation names its own `timeout`.** A
   positive finite duration or `"unbounded"`; none is inherited, and a
   missing one does not compile. A live body and a workflow name none:
   bound a step with `Frond.timeout(effect, duration)`, never
   `Effect.timeout`, which fails with no `TimedOut`. The runtime names a
   `closeTimeout` the same way, and an acquire's options may name its own
   in its place.

3. **An operation writes in `Frond.Journal.stage((stage) => section)`,
   through `Frond.Journal.update(stage, recipe)`.** The stage lands as its
   section succeeds and stays; a section that fails or is interrupted
   lands none of it. One stage per server change. A refresh writes with
   `context.update`. Keep a recipe a function of its `read`: it runs again.

## Rules

15. **Devtools attach in local builds only.**
    - Nothing checks the environment, the names carry the warning, and
      snapshots hold keys, params, values, and failures. `Frond.Sensitive`
      values encode as `"<redacted>"`.
    - Actions run only on node classes passed in `actions.nodes` and
      workflows passed in `actions.workflows`; without them every action is
      refused. Create the tap before the runtime.
    - An agent reads a running app through the hub's tools: `list_runtimes`
      for the `runtimeId`, `read_state` for each `node` and `keyText`, then
      `read_node`, `read_events`, or `search_log`; `call_operation`,
      `refresh`, `invalidate`, `retry`, and `evict` act on it. `list_actions`
      shows what was offered and each input's schema; `open_node` opens an
      instance at a JSON key, and `run_workflow` runs a workflow.
    - To learn what changed a value, attach with `sorus: { writes: true }`
      and search the log with `kind: "write"`. `read_node` with
      `sorus: "deep"` lists each box with its observer count and the paths
      a computed value reads from.

### While the app runs

- Attach once, in development, and keep the hub across changes: the app
  dials again after a reload, and every agent session's `frond-hub` reads
  the same runtimes.
- After a change, read the runtime before the code again: `list_runtimes`
  for the `runtime` name and `runtimeId`, `read_state` for each instance's
  `state`, `incarnation`, and `revision`, then `read_node` or
  `search_log` with `kind: "report"` for the one that looks wrong.
- Act as a user would, with the tool, not by editing code to see what
  happens, then read on from the answer's `afterIndex` with `read_events`
  or `read_timeline`.
- The hub shows what the runtime did; a browser or an end-to-end run
  shows what the user sees. Use both where both work. Where a browser
  cannot start, the hub alone still checks the state: say that the
  screen was not checked. When `list_runtimes` lists nothing, ask for
  the page to be opened or reloaded.
- In an end-to-end run, the hub tells a screen problem from a state
  problem: a `Ready` instance holding the right value under a wrong screen
  is the component's fault; a failed one has its report in the log.
  `frond-hub --record <file>` keeps the run, `--replay <file>` reads it
  later.
- A reload starts another runtime under the same name: take its
  `runtimeId` from `list_runtimes` again. A follower whose owner exited
  answers `HubUnreachable`: restart that MCP server.

## Examples

### Developing with an agent

A coding agent that writes Frond code can see the runtime it changes. The app attaches its runtime
to a local hub, `frond-hub` from `@frondruntime/hub`, and the agent's MCP client launches the same
command and reads the hub's tools: which nodes are loaded, their state and values, every failure
report, event, and Sorus write, and the operations and workflows it may run.

Install the devtools in the app and the hub beside it; the 1.0 beta is under npm's `next` tag.

```bash
bun add -d @frondruntime/devtools@next @frondruntime/hub@next
```

Register the hub with the agent once. For Claude Code, this writes the server into the project's
`.mcp.json`, and the next `claude` started in the project asks to approve it:

```bash
claude mcp add --scope project frond -- bunx --no-install frond-hub
```

For Codex, the same server goes in the project's `.codex/config.toml`. The hub's tools that change
the app, such as running an operation or a workflow, ask for approval on each call, and under
`approval_policy = "never"` Codex refuses them. `default_tools_approval_mode = "approve"` lets the
agent act on the attached app without asking: it runs operations and workflows, and refreshes,
retries, and evicts nodes. It applies to this one server only, and is meant for an app running
locally in development:

```toml
[mcp_servers.frond]
command = "bunx"
args = ["--no-install", "frond-hub"]
default_tools_approval_mode = "approve"
```

Any other MCP client takes a stdio server entry:

```json
{ "mcpServers": { "frond": { "command": "bunx", "args": ["--no-install", "frond-hub"] } } }
```

In development only, the app makes a tap before the runtime starts, so the hub sees its failure
reports and log lines:

```ts
import { Frond } from "@frondruntime/core";
import {
  type AttachOptions,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
} from "@frondruntime/devtools";
import { Effect, Logger } from "effect";

export function startWithTap(realm: NonNullable<AttachOptions["realm"]>) {
  const tap = DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED();
  // The tap's reporter takes failure reports; its logger takes log lines.
  const start = Frond.Runtime.start({
    realm,
    reporters: [tap.reporter],
    closeTimeout: "5 seconds",
  }).pipe(Effect.provide(Logger.layer([tap.logger], { mergeWithExisting: true })));
  return { tap, start };
}
```

Once the runtime runs, the app attaches it with that tap, offering the node classes the agent may act on:

```ts
import {
  type AnyNodeClass,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  type AttachOptions,
  Protocol,
} from "@frondruntime/devtools";

export function attachLocalChat(
  runtime: Parameters<typeof ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED>[0],
  realm: NonNullable<AttachOptions["realm"]>,
  // The tap the runtime was started with, whose failure reports and log lines the hub then sees.
  tap: AttachOptions["tap"],
  nodes: ReadonlyArray<AnyNodeClass> = []
) {
  return ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "chat",
    realm,
    tap,
    actions: { nodes },
  });
}
```

Then, after a change, the agent reads the runtime. These are answers from the playground app,
trimmed. `list_runtimes` names the runtime and its id:

```json
{ "runtime": "playground", "runtimeId": "runtime_1_80785d", "actions": ["Session", "Directory", "Room"], "writes": true, "attached": true }
```

`read_state` with `runtime: "playground"` lists each loaded instance without its value:

```json
{ "node": "Room", "keyText": "{\"roomId\":\"general\"}", "incarnation": 5, "state": "Ready", "live": true, "revision": 2, "validity": { "_tag": "Current" }, "dependencies": [{ "node": "Session", "keyText": "" }, { "node": "Transport", "keyText": "" }] }
```

`search_log` with `kind: "report"` answers why `Session` failed before sign-in, with the frames that
raised it:

```json
{ "index": 3, "kind": "report", "report": { "code": "SignedOut", "outcome": "Failure", "node": { "name": "Session", "incarnation": 1 }, "work": { "kind": "acquire", "job": 1 }, "cause": [{ "name": "SignedOut", "frames": ["…"] }] } }
```

`call_operation` runs `post` on that room as a click would, and answers where to read on from:

```json
{ "outcome": { "_tag": "Success", "value": { "messageId": "m24", "author": "ada" } }, "afterIndex": 22 }
```

## References

Open a file under `references/` when its condition holds.

| File | Read when |
| --- | --- |
| [agent.md](references/agent.md) | Read when a coding agent builds, changes, or tests a Frond app while it runs. Set up the hub once, then read and drive the running runtime after each change and in end-to-end runs. |
| [devtools.md](references/devtools.md) | Read when an agent should inspect or act on a running development runtime, or when a test or script runs a hub. |

## Another skill applies

- `frond-overview`: finding where a call lives, starting a runtime, or the terms Frond uses.
- `frond-operations-and-workflows`: changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes.
- `frond-failures-and-cleanup`: a failure, a retry, a timeout, an error tag, or closing what an acquire opened.
- `frond-react`: a React component that reads nodes or calls their operations.
- `frond-testing-and-tools`: a test with a test runtime and fakes, or reports and events read in code.

`node_modules/@frondruntime/core/AGENTS.md` is the same text at the installed version and wins where it differs. Where it and the docs leave a question open, read the TypeScript source every `@frondruntime` package ships, at `node_modules/@frondruntime/<package>/src`: its comments give the reason for each choice.
