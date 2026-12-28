# Devtools

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/tools/devtools.md.

Sections: Example, Rules, Answers, See also.

## Example

The app attaches its runtime to a local hub over a WebSocket. The hub is an MCP server that an agent's client launches as the `frond-hub` command, and the attachment offers only the node classes in `actions.nodes` and the workflows in `actions.workflows`.

```json
{ "mcpServers": { "frond": { "command": "frond-hub" } } }
```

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

A tap collects failure reports and log lines made before the attachment connects. The runtime is started with it, and the attachment is handed it as `tap`.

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

## Rules

- Attach in local builds only. Nothing checks the environment, the names carry the warning, and snapshots hold keys, params, values, and failures. `Frond.Sensitive` values encode as `"<redacted>"`.
- Actions run only on node classes passed in `actions.nodes` and workflows passed in `actions.workflows`. Without them every action is refused, so a read-only hub needs no list.
- Give an operation or workflow an `input` schema to let the hub check an agent's input. The hub decodes the JSON it is handed with the schema and refuses a mismatch before anything runs; without one, the input reaches the body as it came.
- Create the tap before the runtime. A runtime takes its reporters and loggers at start, so an attachment made later cannot read them.
- Take `runtimeId` from `list_runtimes`, and `node` and `keyText` from `read_state`. An action aimed at a runtime that replaced the attachment's name is refused.
- `sorus: { writes: true }` logs each Sorus update, off by default because the app looks through its nodes' values after every one. It needs `realm`.
- Name a box that stands in no node's value and not in `sorus.shape`, or only inside a computed value: an unnamed one is left out of the write log, since the runtime's own boxes look the same.
- The first `frond-hub` on a port owns it and later ones follow it, so agent sessions share one hub. Restart a follower once its owner exits; its reads say so. `--port <n>` picks a port, 0 any free one.

## Answers

| Call | Answers |
| --- | --- |
| `ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, options)` | An `Attachment` whose `close()` answers one promise. It redials after `reconnectDelay`, doubled after each refused dial up to 16 times `reconnectDelay`, since the browser logs each refused dial. Throws `RangeError` for an option out of range. |
| `ATTACHED_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, options)` | The Effect form: runs until interrupted or its scope closes, and needs a `WebSocketConstructor`. |
| `AttachOptions` | `url` (required), `name`, `realm`, `backlogCapacity`, `reconnectDelay`, `values`, `depthLimit`, `sorus`, `actions`, `tap`. |
| `DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(options)` | A `Tap` with a `reporter` and a `logger`. `TapOptions.capacity` defaults to 1024. |
| `AttachOptions.sorus` | `shape`: the Sorus state `read_sorus_snapshot` reads. `writes`: whether updates go to the log. |
| `encode(value, options)` | JSON-safe `Encoded` data; never throws. |
| `Protocol` | `defaultPort` (17391), `defaultAttachUrl`, and the wire types. |
| `AnyNodeClass`, `AnyWorkflow` | A node class the app may offer in `actions.nodes`, and a workflow it may offer in `actions.workflows`. |
| `list_runtimes`, `read_state`, `read_node`, `read_events`, `read_timeline`, `read_sorus_snapshot`, `search_log`, `list_actions` | Read tools: attachments, instances, one instance in full, retained events, the log, and what the app offered with each input's JSON Schema, or `"unknown"` where it declared none. |
| `read_node` with `sorus: "deep"` | Each box, computed value, atom, and collection in the value with its `path`, `observers`, `dependencies`, and `stages`, and for a computed value the `dependencyPaths` where each source it read stands in the value, or `null` for one the value does not hold. |
| `search_log` with `kind: "write"` | Sorus updates, each with its `stages` and each box, collection, and atom it changed: its `places` by `node` and `path`, and its value before and after. |
| `evict`, `retry`, `invalidate`, `refresh`, `call_operation`, `open_node`, `run_workflow` | Action tools, marked as writes. Each answers an `outcome` and an `afterIndex` to read from. `open_node` takes a `key` as JSON and answers the instance's `keyText` and `result`. |
| `start(options?)` | From `@frondruntime/hub`: an Effect that starts a hub on 127.0.0.1 and answers a `Started` (`port`, `attachUrl`, `readUrl`) once it listens. Closing its scope stops it. Fails with `PortTaken`. |
| `StartOptions` | `port` (default `Protocol.defaultPort`, 0 for any free port), `ringSize` (events kept per runtime, default 10,000), `answerTimeout` (default 5 seconds), `observe` (sees every frame and connection close, in order). |
| `frond-hub --record <file>` | The owner writes its session to the file as JSON Lines, mode 0600; a follower writes nothing. The file holds the app's values with only `Frond.Sensitive` redacted, so keep it out of version control. |
| `frond-hub --replay <file>` | Serves a recording's tools on stdio and binds no port. Reads answer as the owner did when it ended, every runtime detached; reads that ask a runtime and actions answer `RuntimeDetached`. |
| `follow(readUrl)` | An Effect answering the `HubReads` of the hub whose read routes start at `readUrl`. It never fails: a hub it cannot reach or read shows in each read. |
| `HubReads` | The hub's tools as Effects, for a script or a test: `listRuntimes`, `readState`, `readNode`, `readEvents`, `searchLog`, `readSorus`, `listActions`, and `act`, which runs an action. |

## See also

- [Observability](https://frondruntime.dev/docs/tools/observability): reports and events the hub shows
- [Testing](https://frondruntime.dev/docs/tools/testing): test runtimes without a hub
- [Developing with an agent](agent.md): setting the hub up and reading it after each change
- [Agent skills](https://frondruntime.dev/docs/start/skills): installing the skills for an agent
