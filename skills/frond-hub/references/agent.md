# Developing with an agent

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/start/agent.md.

Sections: Example, Rules, After each change, In an end-to-end run, See also.

## Example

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

## Rules

- Attach in development builds only. Nothing checks the environment, and the hub shows keys,
  params, values, and failures; only a `Frond.Sensitive` reads as `"<redacted>"`.
- Attach once, then keep the hub across changes. The app dials again after a reload, and every
  session's `frond-hub` reads the same runtimes: the first one owns the port and later ones
  follow it.
- Offer only what the agent should drive. Actions run only on the node classes in `actions.nodes`
  and the workflows in `actions.workflows`, and with neither the hub reads but never acts.
- Give an operation or workflow an `input` schema, so `list_actions` shows the agent its JSON
  Schema and the hub refuses a wrong input before anything runs.
- Turn on `sorus: { writes: true }` while finding what changed a value. It costs a walk of the
  nodes' values after each update, so leave it off otherwise.

## After each change

Read the runtime the change reached before reading the code again:

1. `list_runtimes`: the attachment's `runtime` name and its current `runtimeId`.
2. `read_state`: the instances loaded, each `state`, `incarnation`, `revision`, `validity`, and
   dependencies. A higher incarnation than before means the instance was evicted and loaded
   again.
3. For an instance that looks wrong: `read_node` for its value, or `search_log` with `node` and
   `kind: "report"` for its failure and frames. `read_node` with `sorus: "deep"` lists each box in
   the value with its observer count and the paths a computed value reads from.
4. Act as the user would: `call_operation`, `refresh`, `invalidate`, `retry`, `evict`, `open_node`
   for an instance at a key nothing has read yet, or `run_workflow`. `list_actions` names what was
   offered and each input's schema.
5. Read what the action did from its `afterIndex`: `read_events`, or `read_timeline` for the one
   instance, with that `afterIndex`.

`search_log` with `kind: "write"` names each box an update changed by node, key, and path, with its
value before and after, which answers what wrote a value the screen shows wrong.

The hub shows what the runtime did; a browser or an end-to-end run shows what the user sees. Use
both where both work. Where a browser cannot start, as in a sandbox, the hub alone still checks
the state: say in the result that the screen was not checked. When `list_runtimes` lists nothing,
ask for the page to be opened or reloaded.

## In an end-to-end run

A browser test or a script drives the screen; the hub shows the runtime under it, which tells a
screen problem from a state problem:

- The instance is `Ready` and `read_node` holds the right value, but the screen shows another: the
  component or its read is wrong.
- The instance is `Failed`, or never loaded: `search_log` with `kind: "report"` has the failure, and
  `read_timeline` the work that led to it.
- The value is wrong: `search_log` with `kind: "write"` names the update that wrote it.

`frond-hub --record <file>` writes the run's log to a file, and `frond-hub --replay <file>` serves
the same read tools from it after the run, for a failure in CI or one that will not happen again.
The file holds the app's values with only `Frond.Sensitive` redacted, so keep it out of version
control.

A page reload starts another runtime under the same name, with another `runtimeId`: take it from
`list_runtimes` again, since an action aimed at the old one is refused with `RuntimeReplaced`. When
the hub that owns the port exits, a follower answers `HubUnreachable` from every tool: restart that
MCP server, and the app dials the new owner on its own.

## See also

- [Devtools](devtools.md): every attach option and hub tool
- [Agent skills](https://frondruntime.dev/docs/start/skills): the `frond-hub` skill carries this page for an agent
- [Reports and observability](https://frondruntime.dev/docs/tools/observability): the reports and events the hub shows
