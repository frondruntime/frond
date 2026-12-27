// The wire protocol between an attached runtime and a devtools hub: JSON text frames over one
// WebSocket per connection, which the attachment dials. Each message is a plain object told apart
// by its `_tag`. A frame is decoded by hand, checking the tag and the type of each field, so a
// frame that is not a message decodes to `undefined` and the side that read it ignores it.
//
// An event crosses as the runtime emitted it. Its decode checks only what every event carries, the
// tag, `seq` and `at`, and never the list of tags, so an event the core adds later crosses with no
// change here.
import type { Frond } from "@frondruntime/core";
import type { Encoded } from "./encoder";

/** The protocol's version, sent in every `Hello`. */
export const version = 2;

/** The port a hub listens on unless it is told another. */
export const defaultPort = 17391;

/** The path a hub accepts attachments on. */
export const attachPath = "/attach";

/** The url of a hub on this machine at the default port and path. */
export const defaultAttachUrl = "ws://127.0.0.1:17391/attach";

/**
 * How much of the app's values crosses: `full`, every value as `encode` writes it, is the only
 * policy so far. See `policy.ts`.
 */
export type ValuePolicy = "full";

/** Every value policy, from the one that says least to the one that says most. */
export const valuePolicies: ReadonlyArray<ValuePolicy> = ["full"];

const isValuePolicy = (value: unknown): value is ValuePolicy =>
  valuePolicies.some((policy) => policy === value);

/**
 * The first message on each connection: the protocol's version, the attachment's name, the
 * runtime's id, `runtime.id`, the same id its spans and its failure reports carry, and the value
 * policy the app will answer at most.
 */
export interface Hello {
  readonly _tag: "Hello";
  readonly version: number;
  readonly name: string;
  readonly runtimeId: string;
  readonly values: ValuePolicy;
  /**
   * The declared names of the node classes the app lets a hub act on, in the order given at
   * attach; none when the app offered none, which turns every action off.
   */
  readonly actions: ReadonlyArray<string>;
  /** Whether the app turned its write log on at attach, so each Sorus update crosses. */
  readonly writes: boolean;
  /**
   * What the app offered, with each operation's and workflow's input as JSON Schema; absent in a
   * Hello from an attachment older than the catalog, which offers no workflows and opens nothing.
   */
  readonly catalog?: Catalog;
}

/**
 * The JSON an input takes, as a JSON Schema document of its schema's JSON side, or `"unknown"`
 * where no schema was declared or the schema has no JSON form.
 */
export type InputShape = { readonly [field: string]: unknown } | "unknown";

/** The node classes and the workflows an app offered at attach, each with what it takes. */
export interface Catalog {
  readonly nodes: ReadonlyArray<{
    readonly name: string;
    readonly operations: ReadonlyArray<{ readonly name: string; readonly input: InputShape }>;
  }>;
  readonly workflows: ReadonlyArray<{ readonly name: string; readonly input: InputShape }>;
}

/**
 * What a hub asks an attached runtime to do to one instance, named by its node's name and its key
 * text, as `runtime.inspect()` lists them: evict it, retry it, mark it stale, refresh it with
 * `params`, or call its `operation` with `input`. Or what it asks of the runtime as a whole: open
 * the offered node `node` at `key`, reading it and making the instance if needed, or run the
 * offered workflow `workflow` with `input`. The params, the key and the input are the hub's JSON:
 * an input is decoded with its declared schema, and the rest is handed to the runtime as it is.
 */
export type Action =
  | {
      readonly _tag: "Evict" | "Retry" | "Invalidate";
      readonly node: string;
      readonly keyText: string;
    }
  | {
      readonly _tag: "Refresh";
      readonly node: string;
      readonly keyText: string;
      readonly params?: unknown;
    }
  | {
      readonly _tag: "Call";
      readonly node: string;
      readonly keyText: string;
      readonly operation: string;
      readonly input?: unknown;
    }
  | { readonly _tag: "OpenNode"; readonly node: string; readonly key?: unknown }
  | { readonly _tag: "RunWorkflow"; readonly workflow: string; readonly input?: unknown };

/** Why the app would not act: see each case's message. */
export type Refusal =
  | "ActionsOff"
  | "InstanceNotFound"
  | "NodeNotOffered"
  | "OperationNotFound"
  | "NoRefresh"
  | "StaticValidity"
  | "WorkflowNotOffered"
  | "AmbiguousName"
  | "InputRefused";

/**
 * How an action ended: `Done` once an evict, retry or mark was stepped; `Success` with what a call,
 * a refresh or a workflow answered, or with the `keyText` and `result` of the instance opened; `Failure` with what it failed or died with, and its report's id when the
 * runtime filed one; or `Refused`, with why, when the app did not act.
 */
export type ActionOutcome =
  | { readonly _tag: "Done" }
  | { readonly _tag: "Success"; readonly value: Encoded }
  | { readonly _tag: "Failure"; readonly error: Encoded; readonly report: string | null }
  | { readonly _tag: "Refused"; readonly reason: Refusal; readonly message: string };

/** A hub's request for the app's Sorus state now, answered once with the same `requestId`. */
export interface SorusRequest {
  readonly _tag: "SorusRequest";
  readonly requestId: string;
}

/**
 * The answer to a `SorusRequest`: whether the app declared a shape and a realm at attach, and
 * `read.snapshot` of that shape, read untracked in its realm and encoded; `null` with none. A
 * declared shape may read `null`, so `declared` tells the two apart.
 */
export interface SorusAnswer {
  readonly _tag: "SorusAnswer";
  readonly requestId: string;
  readonly declared: boolean;
  readonly snapshot: Encoded;
}

/** A hub's request to act, answered once with the same `requestId`. */
export interface ActionRequest {
  readonly _tag: "ActionRequest";
  readonly requestId: string;
  readonly action: Action;
}

/** The answer to an `ActionRequest`, sent once the action ended. */
export interface ActionAnswer {
  readonly _tag: "ActionAnswer";
  readonly requestId: string;
  readonly outcome: ActionOutcome;
}

/**
 * One runtime event, as the runtime emitted it, and how many events were lost since the event sent
 * before it on any connection of the attachment: dropped by a full backlog, taken but not sent
 * when a connection ended, or dropped by the runtime's own queue.
 */
export interface Event {
  readonly _tag: "Event";
  readonly event: Frond.RuntimeEvent;
  readonly dropped: number;
}

/**
 * One log line the runtime's context logged through the attachment's tap: its level, as Effect
 * names it in capitals; when it was logged, in epoch milliseconds; its message and its
 * annotations, encoded; and its cause, written out, when it carries one.
 */
export interface LogLine {
  readonly level: string;
  readonly at: number;
  readonly message: Encoded;
  readonly annotations: { readonly [key: string]: Encoded };
  readonly cause?: string;
}

/**
 * One failure report the runtime delivered to the attachment's tap, and how many reports and log
 * lines of the tap were lost since the one sent before it.
 */
export interface Reported {
  readonly _tag: "Reported";
  readonly report: Frond.Report;
  readonly dropped: number;
}

/**
 * One log line the attachment's tap took, and how many reports and log lines of the tap were lost
 * since the one sent before it.
 */
export interface Logged {
  readonly _tag: "Logged";
  readonly log: LogLine;
  readonly dropped: number;
}

/**
 * One place a Sorus source stands: its path in the value of the instance that `node`, `keyText`
 * and `incarnation` name, or in the app's declared shape, which carries none of the three.
 */
export interface Place {
  readonly node?: string;
  readonly keyText?: string;
  readonly incarnation?: number;
  readonly path: string;
}

/**
 * One Sorus source an update changed: each instance whose value holds it, and the declared shape
 * when that does, as it stood once the update landed; and the name the app gave it in Sorus.
 */
export interface WrittenSource {
  readonly places: ReadonlyArray<Place>;
  readonly name?: string;
}

/** One box an update changed, encoded as it was and as it is. */
export interface WrittenBox extends WrittenSource {
  readonly before: Encoded;
  readonly after: Encoded;
}

/**
 * One collection an update changed: each changed row as `{ key, before, after }`, without `before`
 * for a row it added and without `after` for one it removed; and whether the order of its keys
 * changed.
 */
export interface WrittenCollection extends WrittenSource {
  readonly rows: Encoded;
  readonly reordered: boolean;
}

/**
 * One landed Sorus update of the runtime's realm: when it was seen, in epoch milliseconds, the
 * name the app gave it, if any, the stages it landed, `null` for an unnamed one, and what it
 * changed.
 */
export interface WriteLine {
  readonly at: number;
  readonly name?: string;
  readonly stages: ReadonlyArray<string | null>;
  readonly boxes: ReadonlyArray<WrittenBox>;
  readonly collections: ReadonlyArray<WrittenCollection>;
  /** The atoms it said changed, whose state Sorus does not hold. */
  readonly atoms: ReadonlyArray<WrittenSource>;
}

/** One landed Sorus update, and how many were lost since the one sent before it. */
export interface Written {
  readonly _tag: "Written";
  readonly write: WriteLine;
  readonly dropped: number;
}

/** The answer to a `SnapshotRequest`: the runtime's inspection, one encoded entry per instance. */
export interface SnapshotAnswer {
  readonly _tag: "SnapshotAnswer";
  readonly requestId: string;
  readonly entries: ReadonlyArray<Encoded>;
}

/**
 * A hub's request for the runtime's inspection, answered once with the same `requestId`, its
 * values at `values` or the app's ceiling, whichever says less; at the ceiling when left out. With `sources`, each Sorus source in
 * a value is answered as an `EncodedSource`: its value, what Sorus knows of it, and the paths in
 * the value of the sources it read.
 */
export interface SnapshotRequest {
  readonly _tag: "SnapshotRequest";
  readonly requestId: string;
  readonly values?: ValuePolicy;
  readonly sources?: boolean;
}

/** What the attachment sends the hub. */
export type AttachMessage =
  | Hello
  | Event
  | Reported
  | Logged
  | Written
  | SnapshotAnswer
  | ActionAnswer
  | SorusAnswer;

/** What the hub sends the attachment. */
export type HubMessage = SnapshotRequest | ActionRequest | SorusRequest;

/** Writes one message as the text of one frame. */
export const encodeFrame = (message: AttachMessage | HubMessage): string => JSON.stringify(message);

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Reads a frame's JSON, or `undefined` when the text is not JSON or not an object.
const parse = (frame: string): Fields | undefined => {
  try {
    const value: unknown = JSON.parse(frame);
    return isFields(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

// Only what every event carries is checked, so an event of a tag added later still decodes.
const isEvent = (value: unknown): value is Frond.RuntimeEvent =>
  isFields(value) &&
  typeof value["_tag"] === "string" &&
  typeof value["seq"] === "number" &&
  typeof value["at"] === "number";

// A report is read as plain data, checked only for what the hub reads of it, so a field the core
// adds later crosses with no change here.
const isReport = (value: unknown): value is Frond.Report =>
  isFields(value) && typeof value["id"] === "string" && typeof value["code"] === "string";

const isLogLine = (value: unknown): value is LogLine =>
  isFields(value) &&
  typeof value["level"] === "string" &&
  typeof value["at"] === "number" &&
  isFields(value["annotations"]);

const isWrittenList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((each) => isFields(each) && Array.isArray(each["places"]));

const isWriteLine = (value: unknown): value is WriteLine =>
  isFields(value) &&
  typeof value["at"] === "number" &&
  Array.isArray(value["stages"]) &&
  isWrittenList(value["boxes"]) &&
  isWrittenList(value["collections"]) &&
  isWrittenList(value["atoms"]);

/** Reads a frame the attachment sent; `undefined` when it is not such a message. */
export const decodeAttachFrame = (frame: string): AttachMessage | undefined => {
  const fields = parse(frame);
  switch (fields?.["_tag"]) {
    case "Hello": {
      const sent = fields["version"];
      const { name, runtimeId } = fields;
      // A Hello from before these fields carries none: it sent every value in full, offered no
      // actions and logged no writes.
      const values = fields["values"] ?? "full";
      const actions = fields["actions"] ?? [];
      const writes = fields["writes"] ?? false;
      const { catalog } = fields;
      if (
        typeof sent !== "number" ||
        typeof name !== "string" ||
        typeof runtimeId !== "string" ||
        !isValuePolicy(values) ||
        typeof writes !== "boolean" ||
        !Array.isArray(actions) ||
        !actions.every((each) => typeof each === "string")
      ) {
        return undefined;
      }
      const hello: Hello = {
        _tag: "Hello",
        version: sent,
        name,
        runtimeId,
        values,
        actions,
        writes,
      };
      if (catalog === undefined) {
        return hello;
      }
      return isCatalog(catalog) ? { ...hello, catalog } : undefined;
    }
    case "Event": {
      const { event, dropped } = fields;
      return isEvent(event) && isCount(dropped) ? { _tag: "Event", event, dropped } : undefined;
    }
    case "Reported": {
      const { report, dropped } = fields;
      return isReport(report) && isCount(dropped)
        ? { _tag: "Reported", report, dropped }
        : undefined;
    }
    case "Logged": {
      const { log, dropped } = fields;
      return isLogLine(log) && isCount(dropped) ? { _tag: "Logged", log, dropped } : undefined;
    }
    case "Written": {
      const { write, dropped } = fields;
      return isWriteLine(write) && isCount(dropped)
        ? { _tag: "Written", write, dropped }
        : undefined;
    }
    case "SnapshotAnswer": {
      const { requestId, entries } = fields;
      // The entries were encoded to JSON on the way out, so the parsed array is `Encoded` data.
      return typeof requestId === "string" && Array.isArray(entries)
        ? { _tag: "SnapshotAnswer", requestId, entries: entries as ReadonlyArray<Encoded> }
        : undefined;
    }
    case "SorusAnswer": {
      const { requestId, declared, snapshot } = fields;
      // The snapshot was encoded to JSON on the way out, so what parsed is `Encoded` data.
      return typeof requestId === "string" &&
        typeof declared === "boolean" &&
        snapshot !== undefined
        ? { _tag: "SorusAnswer", requestId, declared, snapshot: snapshot as Encoded }
        : undefined;
    }
    case "ActionAnswer": {
      const { requestId, outcome } = fields;
      return typeof requestId === "string" && isOutcome(outcome)
        ? { _tag: "ActionAnswer", requestId, outcome }
        : undefined;
    }
    default:
      return undefined;
  }
};

const isInputShape = (value: unknown): value is InputShape =>
  value === "unknown" || isFields(value);

const isNamedInput = (value: unknown): boolean =>
  isFields(value) && typeof value["name"] === "string" && isInputShape(value["input"]);

const isCatalog = (value: unknown): value is Catalog =>
  isFields(value) &&
  Array.isArray(value["nodes"]) &&
  value["nodes"].every(
    (node) =>
      isFields(node) &&
      typeof node["name"] === "string" &&
      Array.isArray(node["operations"]) &&
      node["operations"].every(isNamedInput)
  ) &&
  Array.isArray(value["workflows"]) &&
  value["workflows"].every(isNamedInput);

const isOutcome = (value: unknown): value is ActionOutcome => {
  if (!isFields(value)) {
    return false;
  }
  switch (value["_tag"]) {
    case "Done":
      return true;
    case "Success":
      return "value" in value;
    case "Failure":
      return "error" in value && (value["report"] === null || typeof value["report"] === "string");
    case "Refused":
      return typeof value["reason"] === "string" && typeof value["message"] === "string";
    default:
      return false;
  }
};

/**
 * Reads an action as JSON gave it; `undefined` when it is not one. The params, the key or the
 * input stay as they were sent: the attachment checks them.
 */
export const actionOf = (value: unknown): Action | undefined => {
  if (!isFields(value)) {
    return undefined;
  }
  switch (value["_tag"]) {
    case "OpenNode": {
      const { node } = value;
      if (typeof node !== "string") {
        return undefined;
      }
      return "key" in value
        ? { _tag: "OpenNode", node, key: value["key"] }
        : { _tag: "OpenNode", node };
    }
    case "RunWorkflow": {
      const { workflow } = value;
      if (typeof workflow !== "string") {
        return undefined;
      }
      return "input" in value
        ? { _tag: "RunWorkflow", workflow, input: value["input"] }
        : { _tag: "RunWorkflow", workflow };
    }
  }
  const { node, keyText } = value;
  if (typeof node !== "string" || typeof keyText !== "string") {
    return undefined;
  }
  switch (value["_tag"]) {
    case "Evict":
    case "Retry":
    case "Invalidate":
      return { _tag: value["_tag"], node, keyText };
    case "Refresh":
      return "params" in value
        ? { _tag: "Refresh", node, keyText, params: value["params"] }
        : { _tag: "Refresh", node, keyText };
    case "Call": {
      const { operation } = value;
      if (typeof operation !== "string") {
        return undefined;
      }
      return "input" in value
        ? { _tag: "Call", node, keyText, operation, input: value["input"] }
        : { _tag: "Call", node, keyText, operation };
    }
    default:
      return undefined;
  }
};

/** Reads a frame the hub sent; `undefined` when it is not such a message. */
export const decodeHubFrame = (frame: string): HubMessage | undefined => {
  const fields = parse(frame);
  if (fields?.["_tag"] === "SorusRequest") {
    const { requestId } = fields;
    return typeof requestId === "string" ? { _tag: "SorusRequest", requestId } : undefined;
  }
  if (fields?.["_tag"] === "ActionRequest") {
    const { requestId } = fields;
    const action = actionOf(fields["action"]);
    return typeof requestId === "string" && action !== undefined
      ? { _tag: "ActionRequest", requestId, action }
      : undefined;
  }
  if (fields?.["_tag"] !== "SnapshotRequest") {
    return undefined;
  }
  const { requestId, values } = fields;
  if (typeof requestId !== "string" || (values !== undefined && !isValuePolicy(values))) {
    return undefined;
  }
  const request: SnapshotRequest =
    values === undefined
      ? { _tag: "SnapshotRequest", requestId }
      : { _tag: "SnapshotRequest", requestId, values };
  return fields["sources"] === true ? { ...request, sources: true } : request;
};
