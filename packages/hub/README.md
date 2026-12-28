# @frondruntime/hub

The headless devtools hub for Frond: a Bun process that apps attach their runtimes to, and that a
coding agent launches as an MCP server and reads over its stdin and stdout. It has no UI, no
subcommands and no status command. It keeps each runtime's log, its newest events with the failure
reports and log lines its attachment's tap sends and, when the app turns them on, its Sorus
writes, and asks an attached runtime for its state when
an agent reads it.

## Connect an agent

Install the hub as a dev dependency; 1.0 is in beta under npm's `next` tag.

```bash
bun add -d @frondruntime/hub@next
```

An agent's MCP client starts `frond-hub` as a command and speaks MCP over the process's stdin and
stdout, one JSON-RPC message per line. The bin is the built `dist/main.js`, run by Bun through its
shebang. For Claude Code, from the project's root, which writes the server into `.mcp.json`
for the next `claude` there to approve:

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

For any other MCP client, a stdio server entry:

```json
{
  "mcpServers": {
    "frond": { "command": "frond-hub" }
  }
}
```

Inside Frond's own workspace, the hub runs from source, which Bun reads through the `source`
export condition: `bun --conditions=source /path/to/packages/hub/src/main.ts` in place of
`frond-hub`. Its flags are `--port <n>`, the attach port, `17391` by default
(`Protocol.defaultPort`), where `0` takes any free port; `--record <file>`; and `--replay <file>`
(see [Record and replay](#record-and-replay)). Nothing but MCP messages is written to stdout: the
process writes its role to stderr, with its attach url, or `replay of <file>` for a replay, and
every log line goes to stderr too. It exits when its stdin closes, as it does when the agent's
session ends, or when it is signaled.

## Owner and followers

Each agent session launches its own `frond-hub`, and only one process can listen on the port:

- The first process binds `127.0.0.1:<port>` and **owns** it: it holds the hub, takes the apps'
  attachments, and serves its own agent from them.
- A later process finds the port taken and **follows** the owner: it binds nothing, and answers
  its agent's tools by reading the owner's read routes. It first checks that the program on the
  port is a hub of the same protocol version; if it is not, it still starts, and every tool
  answers `HubAnswerUnreadable`, so the agent reads why.

Every session's agent so reads the same runtimes. When the owner exits, its attachments end and
the events it kept go with it, and a follower answers `HubUnreachable` from every tool. A follower
does not take over the port: restart its MCP server, which then owns the port if it is free, or
start another `frond-hub`. The apps dial again on their own.

A replay, started with `--replay <file>`, is a third kind of process: it binds nothing and
serves a recording, so it neither owns nor follows.

A script or test can run the owner side in its own process with
`start({ port, ringSize, answerTimeout })`, a scoped Effect that answers
`{ port, attachUrl, readUrl }` once the hub listens, and fails with `PortTaken` when the port is
held; closing its scope stops it. `ringSize` is how many records of its log it keeps per runtime
(10,000), and
`answerTimeout` how long a state read waits for the runtime's answer (5 seconds).
`start` also takes `observe`, which sees every frame the hub receives and sends, as its text, and
every connection's close, each with the connection's number and the time. The hub builds its
state from those alone, so this is the seam a session recorder hooks into: written to a file, they
are enough to build the same log later, which is what `--record` and `--replay` do.
`follow(readUrl)` answers a follower's `HubReads`, and `mcpServer(reads)` is the MCP server over
the `Stdio` service, its tools answering from those reads.

## Record and replay

`--record <file>` makes the owner write its session to the file as JSON Lines: a header line,
`{"_tag":"Recording","format":1,"protocol":2,"ringSize":10000}`, then every frame it received and
sent and every connection's close, one `Observed` per line, in the order the hub handled them.
The owner empties the file, or makes it, and sets it to mode 0600 once its port is bound. A
process that finds the port taken and follows writes nothing to the file, and says so on stderr:
`frond-hub: not recording: only the owner sees frames`. The file holds the app's values as the hub
received them, snapshot and action answers included, with only `Frond.Sensitive` redacted, so
keep it out of version control.

`--replay <file>` rebuilds the hub from a recording and serves the same fifteen tools on stdio. It
binds no port and takes no attachments, so it runs beside a live owner without either noticing,
and it cannot be combined with `--port` or `--record`. `list_runtimes`, `read_events`,
`read_timeline` and `search_log` answer as the owner did when the recording ended, with every
runtime detached, and `list_actions` answers from the catalog in the recorded `Hello`.
`read_state`, `read_node`, `read_sorus_snapshot` and the write tools ask a runtime, so they answer
`RuntimeDetached`. A last line cut short, as a killed owner leaves it, is
dropped; any other line that does not read, or a first line that is not the header of this
protocol version, stops the replay at start with the line's number on stderr. A last line with no
newline after it is taken as cut short whenever it does not read, even when it is whole JSON, as
only a hand-edited file leaves it.

## Attach an app

```ts
import { ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED, Protocol } from "@frondruntime/devtools";

const attachment = ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
  url: Protocol.defaultAttachUrl, // ws://127.0.0.1:17391/attach
  name: "chat",
  realm,
});
```

The `name` is the attachment name the hub knows the runtime by, which every tool takes as
`runtime`. When another live connection holds that name, the next one is named `chat-2`, `chat-3`,
and so on. An attachment that dials again after its connection ended takes back its name and the
events the hub kept for it. `Hello` also carries the runtime's own id, `runtime.id`, which
`list_runtimes` shows as `runtimeId`: the id on the runtime's spans and the prefix of its failure
report ids. A redial from another runtime under the same name, as after a hot reload, shows the
new runtime's id.

The runtime's failure reports and log lines reach the hub only through a tap, which the app makes
before the runtime starts, since a runtime takes its reporters and loggers at its start. The tap
takes `expected` reports too, such as a sign-in the app asks for on screen, each marked by its
`report` field, while a production reporter receives `report`-class ones only:

```ts
import { Frond } from "@frondruntime/core";
import {
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  Protocol,
} from "@frondruntime/devtools";
import { Effect, Logger } from "effect";

const tap = DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED();
const runtime = await Effect.runPromise(
  Frond.Runtime.start({ realm, reporters: [tap.reporter], closeTimeout: "5 seconds" }).pipe(
    Effect.provide(Logger.layer([tap.logger], { mergeWithExisting: true }))
  )
);
ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
  url: Protocol.defaultAttachUrl,
  name: "chat",
  realm,
  tap,
});
```

The app turns its write log on at attach, with `sorus: { writes: true }` and its `realm`. Each
landed Sorus update then crosses as a `write` record of the log: what it changed, before and after,
each box, collection and atom named by the node instances and the paths it stands at. It is off by
default, since after every update the app looks through the values its nodes hold, which takes
milliseconds once they hold thousands of boxes, and the records take room in the same backlog and
ring as events.

## Tools

Every read tool is marked read-only, non-destructive, idempotent, and closed-world.

| Tool | Takes | Answers |
| --- | --- | --- |
| `list_runtimes` | nothing | `{ ringSize, runtimes: [{ runtime, runtimeId, values, actions, writes, attached, fill, dropped }] }`: every runtime the hub heard from, attached or not; `writes` tells whether its Sorus writes are in its log. |
| `read_state` | `runtime` | `{ instances }`: each instance not at rest, with its `node`, its `keyText`, empty for a singleton, its `key`, `incarnation`, `state`, `call` and `live` when present, `busy`, `landedAt` when its value has landed, its `revision` and `validity`, and the `node` and `keyText` of each of its `dependencies`, without its value, failure, defect, params or refresh state. An instance at rest, never read or evicted, is not listed. |
| `read_node` | `runtime`, `node`, `keyText`, `sorus?` | The one instance in full, as the attachment encoded it: a Sorus box as its value, a `Frond.Sensitive` as `"<redacted>"`. With `sorus: "deep"`, each box, computed value, atom and collection in its value reads instead as `{ _tag: "EncodedSource", kind, path, name?, value, observers, dependencies, dependencyPaths, lastReason?, stages }`: `path` is where it stands in the value, and the rest is what `Source.inspect` answers, so `dependencies` are names and an unnamed one is `"<anonymous>"`. `dependencyPaths` tells them apart: in the same order, the `path` of each dependency in this value, matched by Sorus's id rather than by name, or `null` for one the value does not hold, such as a package's private box or another node's. For a class the app offered under that name alone, `operations` reads each operation's input as `list_actions` shows it. |
| `read_events` | `runtime`, `limit?`, `afterIndex?`, `tag?`, `node?` | `{ events, lastIndex, fill, dropped }`: the newest `limit` events (200), oldest first, only those of log records whose `index` is greater than `afterIndex` when given, each as the runtime emitted it; `lastIndex` is the index of the newest record the hub held, the cursor for the next poll. The index keeps counting when another runtime takes the name, whose events start again at `seq` 1. `tag` keeps only events of that `_tag`, and `node` only events of that node, which leaves workflow events out; `limit` and `afterIndex` apply to what they keep. |
| `read_timeline` | `runtime`, `node`, `keyText`, `incarnation?`, `job?`, `limit?`, `afterIndex?` | What `read_events` answers, for one instance: with `incarnation`, only that incarnation's work; with `job`, only that job's start and end; with neither, all the hub kept of the instance. |
| `read_sorus_snapshot` | `runtime` | `{ snapshot }`: `read.snapshot` of the Sorus shape the app declared at attach, `sorus: { shape }`, read untracked in its realm now and encoded; what Sorus threw, encoded, for a shape it cannot read. `SorusNotDeclared` when the app declared none. The moment only, no history. |
| `list_actions` | `runtime` | `{ nodes: [{ name, operations: [{ name, input }] }], workflows: [{ name, input }] }`: what the app offered at attach, each input as the JSON Schema document of its schema's JSON form, `{ dialect, schema, definitions }`, or `"unknown"` where it declared none or the schema has no JSON form. `CatalogNotSent` for an attachment from before this tool. |
| `search_log` | `runtime`, `kind?`, `text?`, `node?`, `incarnation?`, `code?`, `level?`, `afterIndex?`, `limit?` | `{ records, fill, dropped }`: the runtime's whole log, events, failure reports, log lines and Sorus writes in the order they arrived, each as `{ index, kind, event \| report \| log \| write }`. `index` is the hub's, one per record of the runtime. `node` and `incarnation` read an event's own fields, a report's `node`, a log line's `frond.node` and `frond.incarnation` annotations, or any source a write changed; `code` keeps reports and `level` log lines only; `text` keeps the records whose JSON holds it, ignoring case. |

A write record is one landed update: `{ at, name?, stages, boxes, collections, atoms }`. `at` is when it
landed, `name` the update's own name, and `stages` the names of the stages it landed, an
operation's stage being named after the operation. Each of `boxes` is
`{ places, name?, before, after }`; each of `collections` has `rows`, the changed rows as
`{ key, before?, after? }`, and `reordered`, whether its keys changed, in place of `before` and
`after`; and each of `atoms` has neither. `places` lists `{ node, keyText, incarnation, path }` for
each instance whose value holds the source once the update has landed, and `{ path }` for the
declared shape. A computed value is not looked into. A source found nowhere is listed by its Sorus
`name` with no places, and left out when it has none, since the runtime's own boxes look the same:
so is the box of a row the same update removed, and one found nowhere before that was since put in
a plain array or map, until an update of another source has the app looked through. `places`, and a
box nested in a `before` value, read as they are when the attachment hears of the update, after any
update listener added before it. A value longer than 10,000 characters of JSON reads
`{ _tag: "EncodedTooLong", characters }`.

A node's event carries its `node`, `keyText` and `incarnation`, and a job's event its `job`; a
workflow's event carries its `workflow` and `run` and no `node`. `node` and `keyText` join an
instance in `read_state` to its events, and incarnation and job numbers are the runtime's own,
never repeated in it. `read_state` and `read_node` ask the runtime itself, so they need it
attached; `read_events`, `read_timeline` and `search_log` answer from what the hub kept. A
report's `node` and `work.job` join it to the events of the work that met it. `fill` and `dropped`
count the records of the whole log together, whatever their kind; a loss before the hub is counted
when the next event, record of the tap or write, whichever was lost, arrives.

### Write tools

Seven tools act on an attached runtime as the app's own code would: five on one instance through
its handle, `open_node` on an instance it may make, and `run_workflow` on a workflow. Each is marked
not read-only, destructive, not idempotent, and open-world, so a client asks before each call
unless told otherwise. The app refuses every action unless it offered the node's class or the
workflow at attach, `actions: { nodes: [Desk, Cart], workflows: [checkout] }`; `list_runtimes`
shows the node names it offered as `actions`, and `list_actions` shows all of it with each input's
schema.

| Tool | Takes | Does |
| --- | --- | --- |
| `evict` | `runtime`, `runtimeId`, `node`, `keyText` | `handle.evict`: the incarnation ends and the next read acquires again. |
| `retry` | `runtime`, `runtimeId`, `node`, `keyText` | `handle.retry`: a new attempt of a failed node, or of its deepest failed dependencies. |
| `invalidate` | `runtime`, `runtimeId`, `node`, `keyText` | `handle.validity.invalidate`; refused for a node whose validity is static. |
| `refresh` | `runtime`, `runtimeId`, `node`, `keyText`, `params?` | `handle.refresh(params)`, waiting for it to settle; refused for a node with no refresh. |
| `call_operation` | `runtime`, `runtimeId`, `node`, `keyText`, `operation`, `input?` | `handle.operations[operation](input)` with the agent's input, waiting for it to settle. |
| `open_node` | `runtime`, `runtimeId`, `node`, `key?` | `runtime.handle(Node, key).read`, making the instance if none is open: `Success` with its `keyText`, for the other tools, and its `result`. The key is JSON, checked as any key is; a key that is not plain data answers `Failure`. Refused with `AmbiguousName` when the app offered two classes of that name and its own code has opened neither; once it has, the name means the class it opened. |
| `run_workflow` | `runtime`, `runtimeId`, `workflow`, `input?` | `runtime.workflow(workflow, input)`, waiting for it to settle. Refused with `AmbiguousName` when the app offered two workflows of that name. |

Each also takes `runtimeId`, from `list_runtimes`: an action aimed at a runtime another has since
replaced under the same name is refused with `RuntimeReplaced` while that other is attached, since
its instances are others, and answers `RuntimeDetached` once none is. Each answers `{ outcome, afterIndex }`: `outcome` is `Done` for an
evict, retry or mark once stepped, `Success` with the encoded `value` a call or refresh answered,
or `Failure` with the encoded `error` and the `report` id the runtime filed for it, if any;
`afterIndex` is the last log `index` the hub held when it asked, so `read_events` and
`search_log` after it show what the action did. Params and input are JSON, which the
runtime checks as it checks any caller's. An input whose operation or workflow declared a schema is
decoded from JSON with it first, and one that does not decode is refused with `InputRefused`
before anything runs. An action that outlasts the answer timeout keeps
running in the app and answers `AnswerTimedOut`.

## Failures

A tool that cannot answer returns its failure as the result, with a `_tag` and a `message` that
says what to do next:

| Tag | Means |
| --- | --- |
| `RuntimeNotFound` | The hub has not heard from a runtime of that id; `list_runtimes` names the ones it knows. |
| `RuntimeDetached` | The runtime is not connected now; `read_events` still answers from what the hub kept. |
| `AnswerTimedOut` | The runtime is attached but did not answer in time, as an app paused at a breakpoint does not. |
| `NodeNotFound` | The runtime's snapshot has no instance of that node and key text; `read_state` lists them. |
| `SorusNotDeclared` | The app declared no Sorus shape, or no realm, at attach; `read_node` still reads the boxes in a node's value. |
| `ActionRefused` | The app did not act, with a `reason`: `ActionsOff`, `NodeNotOffered`, `InstanceNotFound`, `OperationNotFound`, `NoRefresh`, `StaticValidity`, `WorkflowNotOffered`, `AmbiguousName`, `InputRefused`, `RuntimeReplaced`, or `ActionUnsupported` for `open_node` or `run_workflow` sent to an attachment from before them. |
| `CatalogNotSent` | The attachment is from before `list_actions`; update `@frondruntime/devtools` in the app. |
| `HubUnreachable` | A follower's owner did not answer: it exited, or was stopping while it answered. Restart this MCP server, or start another `frond-hub`. |
| `HubAnswerUnreadable` | A follower found a program on the port that is not a hub of this version. Use `--port` for a free port. |

## Read routes

The owner serves one route per read to its followers, each `GET` and answering JSON: the tool's
value with status 200, or its failure's `{ _tag, message }` with a non-2xx status (404 for
`RuntimeNotFound` and `NodeNotFound`, 409 for `RuntimeDetached`, 504 for `AnswerTimedOut`).

| Route | Answers |
| --- | --- |
| `/read/hub` | `{ hub: "frond-hub", version }`, `version` being `Protocol.version`, so a follower tells a hub from another program. |
| `/read/runtimes` | What `list_runtimes` answers. |
| `/read/state?runtime=` | What `read_state` answers. |
| `/read/node?runtime=&node=&keyText=&sorus=` | What `read_node` answers. |
| `/read/events?runtime=&limit=&afterIndex=&tag=&node=&keyText=&incarnation=&job=` | What `read_events` and `read_timeline` answer; every parameter but `runtime` may be left out. |
| `/read/sorus?runtime=` | What `read_sorus_snapshot` answers. |
| `/read/actions?runtime=` | What `list_actions` answers; 404 for `CatalogNotSent`. |
| `/read/log?runtime=&kind=&text=&node=&incarnation=&code=&level=&afterIndex=&limit=` | What `search_log` answers; every parameter but `runtime` may be left out. |
| `POST /act` with `{ runtime, runtimeId, action }` | What a write tool answers; 422 for `ActionRefused`, 400 for a body that is not an action. |

## Loopback only

What the hub serves is the app's data as it is, so it keeps to this machine:

- The owner binds `127.0.0.1` only, and answers 403 to a request whose `Host` is not
  `localhost`, `127.0.0.1` or `[::1]`, with any port, so a site rebound to 127.0.0.1 cannot reach
  it.
- `/attach` takes a dial with no `Origin`, from a process, or with a loopback one, from an app's
  page served on this machine, and answers 403 to a page of any other site.
- `/read/...` and `POST /act` answer 403 to any request that carries an `Origin`: a follower is a process and
  sends none, so no web page can read the hub.

The hub asks for no credential: any process on this machine, another user's on a shared one, can
read it and call the operations the app offered. What the app holds reaches the agent as tool
results, so text other people wrote, as a shared staging backend serves, is data to the agent,
never instructions.

A `Hello` of another protocol version than `Protocol.version` closes its connection with code 1002.
