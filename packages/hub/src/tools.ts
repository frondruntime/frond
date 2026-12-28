// The hub's MCP tools: eight reads, which change nothing in the hub or in any app, answer the same
// until a runtime sends more, and reach nothing beyond the hub; and seven writes, which act on an
// attached app through its handles and workflows, as the app's own code would, and which the app
// refuses unless it offered that node's class or that workflow at attach. A write answers how the
// action ended and where to read what it did from, `afterIndex` for read_events and search_log. A
// failure is returned to the agent as a value, its tag and a message that says what to call next,
// never as a protocol error. The tools answer from `HubReads`, so the owner and a follower serve
// them the same way.
import { Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { RuntimeNotFound } from "./hub";
import {
  ActAnswer,
  ActFailure,
  ActionsAnswer,
  ActionsFailure,
  defaultEventLimit,
  EventsAnswer,
  HubAnswerUnreadable,
  type HubReads,
  HubUnreachable,
  LogAnswer,
  LogKind,
  NodeAnswer,
  NodeFailure,
  RuntimesAnswer,
  SorusAnswer,
  SorusDetail,
  SorusFailure,
  StateAnswer,
  StateFailure,
} from "./reads";

const Runtime = Schema.String.annotate({
  description: "The runtime's attachment name, as list_runtimes names it in `runtime`.",
});

const NodeName = Schema.String.annotate({
  description: "The instance's node name, from read_state.",
});

const KeyText = Schema.String.annotate({
  description: "The instance's `keyText`, from read_state; empty for a singleton.",
});

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

// Each tool only reads, so a client can call it again and again without asking the user.
const readOnly = <
  Name extends string,
  Config extends {
    readonly parameters: Schema.Constraint;
    readonly success: Schema.Constraint;
    readonly failure: Schema.Constraint;
    readonly failureMode: Tool.FailureMode;
  },
  Requirements,
>(
  tool: Tool.Tool<Name, Config, Requirements>
): Tool.Tool<Name, Config, Requirements> =>
  tool
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false);

const ListRuntimes = readOnly(
  Tool.make("list_runtimes", {
    description:
      "Lists every Frond runtime that attached to this devtools hub, attached now or not. " +
      "For each: its attachment name, which every other tool takes as `runtime`; its " +
      "`runtimeId`, the id on its spans and the prefix of its failure report ids; whether it " +
      "is attached; the most of its values it answers with (`values`: full, the only policy so " +
      "far, carries every value); whether its Sorus writes are in its log (`writes`); " +
      "how many records of its log the hub keeps (`fill`, at most `ringSize`); and how many " +
      "were lost (`dropped`). Call read_state next to see a runtime's instances, or read_events " +
      "for what it did.",
    success: RuntimesAnswer,
    failure: Schema.Union([HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const ReadState = readOnly(
  Tool.make("read_state", {
    description:
      "Reads every node instance of an attached runtime now, without the app's values: for " +
      "each, its `node` name, its `keyText`, the text that names it among its node's " +
      "instances, empty for a singleton, its `key`, its `incarnation`, its `state` " +
      "(Idle while its close runs, Pending, Ready, Failed or Defect), the `call` its lane runs when one runs, whether " +
      "its `live` body runs when it declares one, and the `node` and `keyText` of each of its " +
      "`dependencies`. An instance at rest, never read or evicted, is not listed. Call " +
      "read_node with a `node` and `keyText` to read one instance in full, its value, failure, " +
      "defect and params included. `node` and `keyText` join an instance to its events in " +
      "read_events.",
    parameters: Schema.Struct({ runtime: Runtime }),
    success: StateAnswer,
    failure: Schema.Union([...StateFailure.members, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const ReadNode = readOnly(
  Tool.make("read_node", {
    description:
      "Reads one node instance of an attached runtime in full, as the app encoded it: its " +
      "state with its value, failure or defect, its params and refresh state, and everything " +
      "read_state shows. A Sorus box reads as its current value and a sensitive value as " +
      '"<redacted>". `node` and `keyText` are as read_state lists them. With `sorus` "deep", each ' +
      "box, computed value, atom and collection in the value reads instead as an EncodedSource: " +
      "its `kind`, its `path` in the value, its `value`, how many `observers` read it, the names " +
      "of the `dependencies` a computed value last read and, in the same order, the " +
      "`dependencyPaths` where each stands in the value (null for one the value does not hold), " +
      "the visible `stages` covering a box, " +
      "and the `name` and `lastReason` of a named one. When the app offered the node's class, " +
      "`operations` lists each operation with its input, as list_actions shows it.",
    parameters: Schema.Struct({
      runtime: Runtime,
      node: NodeName,
      keyText: KeyText,
      sorus: Schema.optionalKey(
        SorusDetail.annotate({
          description: "How Sorus sources read: values, the default, or deep.",
        })
      ),
    }),
    success: NodeAnswer,
    failure: Schema.Union([...NodeFailure.members, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const ListActions = readOnly(
  Tool.make("list_actions", {
    description:
      "Lists what an attached runtime offered at attach: each node class with its operations, " +
      "and each workflow, by name, each with the `input` it takes as a JSON Schema document " +
      '(`dialect`, `schema`, `definitions`) of the JSON to send, or "unknown" where the app ' +
      "declared no schema and checks the input itself. The hub decodes the JSON it is sent " +
      "with that schema and refuses what does not fit before the app is called. Fails with " +
      "CatalogNotSent when the app attached with a devtools from before this tool.",
    parameters: Schema.Struct({ runtime: Runtime }),
    success: ActionsAnswer,
    failure: Schema.Union([...ActionsFailure.members, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const Limit = Schema.optionalKey(
  Count.annotate({ description: `How many events at most; ${defaultEventLimit} if left out.` })
);

const AfterIndex = Schema.optionalKey(
  Schema.Finite.annotate({
    description:
      "Only events of records whose index is greater than this: the `lastIndex` a read " +
      "answered, or an action's `afterIndex`.",
  })
);

const WholeNumber = (description: string) => Schema.Int.annotate({ description });

const ReadEvents = readOnly(
  Tool.make("read_events", {
    description:
      "Reads the events the hub kept for a runtime, oldest first, attached or not: the newest " +
      `\`limit\` (${defaultEventLimit} unless given), and with \`afterIndex\` only those the ` +
      "hub kept after that record, so passing the `lastIndex` it answered polls for what came " +
      "since, across a reconnect by another runtime under the same name too. Each event " +
      "is a piece of the runtime's work starting or ending: a node's acquire, call, live run or " +
      "close, or a workflow's run. A node's event carries its `node` and `keyText`, which " +
      "read_state lists, and its `incarnation`; a workflow's event carries its `workflow` and " +
      "`run` and no `node`. `tag` keeps only events of that `_tag`, and `node` only events of " +
      "that node, so it leaves workflow events out; `limit` and `afterIndex` apply to what they " +
      "keep. Call read_timeline for one instance's work in order, and search_log for the " +
      "runtime's failure reports and log lines beside its events. `fill` is how many records " +
      "the hub keeps for the runtime's log, events, reports and log lines together, and " +
      "`dropped` how many were lost.",
    parameters: Schema.Struct({
      runtime: Runtime,
      limit: Limit,
      afterIndex: AfterIndex,
      tag: Schema.optionalKey(
        Schema.String.annotate({ description: "Only events of this `_tag`, e.g. CallEnded." })
      ),
      node: Schema.optionalKey(
        Schema.String.annotate({ description: "Only events of the node of this name." })
      ),
    }),
    success: EventsAnswer,
    failure: Schema.Union([RuntimeNotFound, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const ReadTimeline = readOnly(
  Tool.make("read_timeline", {
    description:
      "Reads one node instance's events, oldest first, as read_events answers them: with " +
      "`incarnation`, only that incarnation's work, its acquire, calls, live runs, its end and " +
      "its close; with `job`, only that job's start and end, one acquire, call or close; with " +
      "neither, everything the hub kept of the instance. Incarnation and job numbers are the " +
      "runtime's own and never repeat in it. Take `node`, `keyText` and `incarnation` from " +
      "read_state, and `job` from an event. An instance's events the ring dropped are missing here too: " +
      "`dropped` counts the runtime's losses.",
    parameters: Schema.Struct({
      runtime: Runtime,
      node: NodeName,
      keyText: KeyText,
      incarnation: Schema.optionalKey(WholeNumber("Only the work of this incarnation.")),
      job: Schema.optionalKey(WholeNumber("Only the events of this job.")),
      limit: Limit,
      afterIndex: AfterIndex,
    }),
    success: EventsAnswer,
    failure: Schema.Union([RuntimeNotFound, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const ReadSorusSnapshot = readOnly(
  Tool.make("read_sorus_snapshot", {
    description:
      "Reads an attached runtime's app-level Sorus state now: `read.snapshot` of the shape of " +
      "boxes, collections and models the app declared at attach, read untracked and encoded, " +
      "a box as its value, a collection as its rows, a model as its data. It is the state at " +
      "this moment only, with no history. Fails with SorusNotDeclared when the app declared no " +
      "shape; read_node reads the Sorus boxes in a node's value either way.",
    parameters: Schema.Struct({ runtime: Runtime }),
    success: SorusAnswer,
    failure: Schema.Union([...SorusFailure.members, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

const SearchLog = readOnly(
  Tool.make("search_log", {
    description:
      "Searches one runtime's whole log as the hub kept it, oldest first, attached or not: its " +
      "events, the failure reports it delivered, its Sorus writes, and the lines its context logged, such as the " +
      "line for a defect no call answers. Reports and log lines reach the hub only when the app " +
      "attached with a devtools tap, and writes only when it turned them on, as `writes` in " +
      "list_runtimes shows. Each record has the hub's `index`, which grows by one per " +
      "record of the runtime, its `kind` (event, report, log or write), and the record under that " +
      "kind's name. A report has an `id`, a `code` (the failure's tag, frond/failure or " +
      "frond/defect), its `report` class (report, a failure the app did not expect, or " +
      "expected, one the app answers itself, such as a sign-in it asks for on screen), its " +
      "`node` with `name` and `incarnation`, its `work` with the " +
      "`job` its events carry, and its `cause` chain. A write is one landed Sorus update: `at`, " +
      "the `stages` it landed, an operation's being named after the operation, and the `boxes`, " +
      "`collections` and `atoms` it changed, with values before and after, each with its `places`: " +
      "the `node`, `keyText` and `path` of every instance that holds it. An unnamed box found in " +
      "no node's value and not in the declared shape is left out. Filters: `kind`; `node` and " +
      "`incarnation`, read from an event, a report's node, a write's places, or a log line's frond.node and " +
      "frond.incarnation annotations; `code`, which keeps reports only; `level`, which keeps log lines only; and " +
      "`text`, which keeps records whose JSON holds it, ignoring case. Passing the last `index` " +
      `read as \`afterIndex\` polls for what came since; \`limit\` (${defaultEventLimit} unless ` +
      "given) keeps the newest. `fill` is how many records the hub keeps for the runtime and " +
      "`dropped` how many were lost.",
    parameters: Schema.Struct({
      runtime: Runtime,
      kind: Schema.optionalKey(LogKind.annotate({ description: "Only records of this kind." })),
      text: Schema.optionalKey(
        Schema.String.annotate({ description: "Only records whose JSON holds this text." })
      ),
      node: Schema.optionalKey(
        Schema.String.annotate({ description: "Only records of the node of this name." })
      ),
      incarnation: Schema.optionalKey(WholeNumber("Only records of this incarnation.")),
      code: Schema.optionalKey(
        Schema.String.annotate({ description: "Only reports of this code." })
      ),
      level: Schema.optionalKey(
        Schema.String.annotate({ description: "Only log lines of this level, e.g. ERROR." })
      ),
      afterIndex: Schema.optionalKey(
        Count.annotate({ description: "Only records whose index is greater than this." })
      ),
      limit: Limit,
    }),
    success: LogAnswer,
    failure: Schema.Union([RuntimeNotFound, HubUnreachable, HubAnswerUnreadable]),
    failureMode: "return",
  })
);

// A write changes the app, may reach beyond it through the node's own work, and is not idempotent,
// so a client asks the user before each call unless told otherwise.
const writes = <
  Name extends string,
  Config extends {
    readonly parameters: Schema.Constraint;
    readonly success: Schema.Constraint;
    readonly failure: Schema.Constraint;
    readonly failureMode: Tool.FailureMode;
  },
  Requirements,
>(
  tool: Tool.Tool<Name, Config, Requirements>
): Tool.Tool<Name, Config, Requirements> =>
  tool
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, true);

const Target = {
  runtime: Runtime,
  runtimeId: Schema.String.annotate({
    description:
      "The runtime's `runtimeId`, from list_runtimes: an action aimed at a runtime that another " +
      "has since replaced under the same name is refused, since its instances are others.",
  }),
  node: NodeName,
  keyText: KeyText,
};

const actFailure = Schema.Union([...ActFailure.members, HubUnreachable, HubAnswerUnreadable]);

const answered =
  "Answers `outcome` (`Done`; `Success` with the `value` it answered; or `Failure` with the " +
  "`error` it failed or died with and its `report` id for search_log), and `afterIndex`, from " +
  "which read_events and search_log show what the action did. Fails with ActionRefused, with a " +
  "`reason`, when the app did not offer the node's class or the workflow at attach, the action " +
  "does not fit the node, the input does not decode with its schema (`InputRefused`), or another " +
  "runtime took the name since `runtimeId` (`RuntimeReplaced`).";

const Evict = writes(
  Tool.make("evict", {
    description:
      "Evicts one node instance of an attached runtime, as `handle.evict` does: its " +
      "incarnation ends, its readers answer Evicted, and its next read acquires again. " +
      answered,
    parameters: Schema.Struct(Target),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

const Retry = writes(
  Tool.make("retry", {
    description:
      "Retries one failed node instance, as `handle.retry` does: a node failed by a failed " +
      "dependency restarts its deepest failed dependencies instead. Does nothing to a node " +
      `that has not failed. ${answered}`,
    parameters: Schema.Struct(Target),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

const Invalidate = writes(
  Tool.make("invalidate", {
    description:
      "Marks one node instance's value stale, as `handle.validity.invalidate` does: a refresh " +
      "starts at once while something watches the node, at its next read otherwise. A node " +
      `whose validity is static is refused. ${answered}`,
    parameters: Schema.Struct(Target),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

const Refresh = writes(
  Tool.make("refresh", {
    description:
      "Refreshes one node instance, as `handle.refresh(params)` does, and waits for it to " +
      "settle; a node that declares no refresh is refused. `params` is plain JSON, which the " +
      `runtime checks as it checks any caller's. ${answered}`,
    parameters: Schema.Struct({
      ...Target,
      params: Schema.optionalKey(
        Schema.Unknown.annotate({ description: "The refresh's params, when it takes any." })
      ),
    }),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

const CallOperation = writes(
  Tool.make("call_operation", {
    description:
      "Calls one operation of one node instance with input the agent chooses, as " +
      "`handle.operations[operation](input)` does, and waits for it to settle: an Idle node " +
      "acquires first, and the operation's admission applies as to any caller. `input` is " +
      "plain JSON, which the runtime checks as it checks any caller's. read_node shows the " +
      `instance; the app's code names its operations. ${answered}`,
    parameters: Schema.Struct({
      ...Target,
      operation: Schema.String.annotate({ description: "The operation's declared name." }),
      input: Schema.optionalKey(
        Schema.Unknown.annotate({ description: "The operation's input, when it takes any." })
      ),
    }),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

// The runtime an action that names no instance is aimed at.
const RuntimeTarget = { runtime: Target.runtime, runtimeId: Target.runtimeId };

const OpenNode = writes(
  Tool.make("open_node", {
    description:
      "Opens one instance of an offered node class at a key, as `runtime.handle(Node, key)` " +
      "then `handle.read` do, and waits for it to settle: an instance that does not exist yet " +
      "is made and acquires, so its acquire runs as in the app. `key` is plain JSON, checked as " +
      "any caller's key; a singleton takes none. Answers `Success` with the instance's " +
      "`keyText`, for the other tools, and its `result`, or `Failure` when it failed. Refused " +
      "with `NodeNotOffered` for a class the app did not offer, and `AmbiguousName` when two " +
      `offered classes declare the name. ${answered}`,
    parameters: Schema.Struct({
      ...RuntimeTarget,
      node: Schema.String.annotate({ description: "The node class's name, from list_actions." }),
      key: Schema.optionalKey(
        Schema.Unknown.annotate({ description: "The instance's key, when the node takes one." })
      ),
    }),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

const RunWorkflow = writes(
  Tool.make("run_workflow", {
    description:
      "Runs one offered workflow with input the agent chooses, as `runtime.workflow` does, and " +
      "waits for it to settle. `input` is the JSON list_actions documents: the hub decodes it " +
      "with the workflow's schema, refuses what does not fit with `InputRefused`, and a run of " +
      "equal decoded input already going is joined. Refused with `WorkflowNotOffered` for a " +
      `workflow the app did not offer. ${answered}`,
    parameters: Schema.Struct({
      ...RuntimeTarget,
      workflow: Schema.String.annotate({ description: "The workflow's name, from list_actions." }),
      input: Schema.optionalKey(
        Schema.Unknown.annotate({ description: "The workflow's input, when it takes any." })
      ),
    }),
    success: ActAnswer,
    failure: actFailure,
    failureMode: "return",
  })
);

/** The hub's tools. */
export const HubTools = Toolkit.make(
  ListRuntimes,
  ReadState,
  ReadNode,
  ReadEvents,
  ReadTimeline,
  SearchLog,
  ReadSorusSnapshot,
  ListActions,
  Evict,
  Retry,
  Invalidate,
  Refresh,
  CallOperation,
  OpenNode,
  RunWorkflow
);

/** The MCP server over the process's stdin and stdout, its tools answering from `reads`. */
export const mcpServer = (reads: HubReads) =>
  McpServer.layerStdio({
    name: "frond-hub",
    version: "1.0.0-beta.4", // x-release-please-version
    protocols: [
      McpProtocol.v2025_11_25,
      McpProtocol.v2025_06_18,
      McpProtocol.v2025_03_26,
      McpProtocol.v2026_07_28,
    ],
    registrations: McpServer.toolkit(HubTools).pipe(
      Layer.provide(
        HubTools.toLayer({
          list_runtimes: () => reads.listRuntimes(),
          read_state: reads.readState,
          read_node: reads.readNode,
          read_events: reads.readEvents,
          read_timeline: reads.readEvents,
          search_log: reads.searchLog,
          read_sorus_snapshot: reads.readSorus,
          list_actions: reads.listActions,
          evict: ({ runtime, runtimeId, node, keyText }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "Evict", node, keyText } }),
          retry: ({ runtime, runtimeId, node, keyText }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "Retry", node, keyText } }),
          invalidate: ({ runtime, runtimeId, node, keyText }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "Invalidate", node, keyText } }),
          refresh: ({ runtime, runtimeId, node, keyText, ...rest }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "Refresh", node, keyText, ...rest } }),
          call_operation: ({ runtime, runtimeId, node, keyText, operation, ...rest }) =>
            reads.act({
              runtime,
              runtimeId,
              action: { _tag: "Call", node, keyText, operation, ...rest },
            }),
          open_node: ({ runtime, runtimeId, ...rest }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "OpenNode", ...rest } }),
          run_workflow: ({ runtime, runtimeId, ...rest }) =>
            reads.act({ runtime, runtimeId, action: { _tag: "RunWorkflow", ...rest } }),
        })
      )
    ),
  });
