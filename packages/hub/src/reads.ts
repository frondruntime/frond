// The seven reads and the one action the hub's tools answer, as one interface with two
// implementations: the owner's, over the hub it holds, and a follower's, over the owner's routes
// (`follower.ts`). The tools are written once against the interface, so an agent reads the same
// from either process; two tools, `read_events` and `read_timeline`, answer from the one events
// read, `search_log` reads the same log with every kind of record in it, and the seven write tools
// share the one action.
import { type Encoded, Protocol } from "@frondruntime/devtools";
import { Effect, Schema } from "effect";
import {
  ActionRefused,
  AnswerTimedOut,
  type ArrivedEvent,
  CatalogNotSent,
  type Hub,
  type LogRecord,
  NodeNotFound,
  RuntimeDetached,
  RuntimeNotFound,
  SorusNotDeclared,
} from "./hub";

/** The hub a follower reads from did not answer: it exited, or no longer listens. */
export class HubUnreachable extends Schema.TaggedError<HubUnreachable>()("HubUnreachable", {
  message: Schema.String,
}) {}

/** The program on the port answered what a hub of this version does not: it is not one. */
export class HubAnswerUnreadable extends Schema.TaggedError<HubAnswerUnreadable>()(
  "HubAnswerUnreadable",
  { message: Schema.String }
) {}

/** How many events `read_events`, or records `search_log`, answers with no `limit` named. */
export const defaultEventLimit = 200;

/** The kinds of record a runtime's log holds. */
export const LogKind = Schema.Literals(["event", "report", "log", "write"]);

/** How `read_node` answers the Sorus sources in a value. */
export const SorusDetail = Schema.Literals(["values", "deep"]);

/** What `list_runtimes` answers. */
export const RuntimesAnswer = Schema.Struct({
  ringSize: Schema.Int,
  runtimes: Schema.Array(
    Schema.Struct({
      runtime: Schema.String,
      runtimeId: Schema.String,
      // An owner hub from before these fields sent every value in full, offered no actions and
      // logged no writes.
      values: Schema.Literals(Protocol.valuePolicies).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("full" as const))
      ),
      actions: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
      writes: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
      attached: Schema.Boolean,
      fill: Schema.Int,
      dropped: Schema.Int,
    })
  ),
});

// An input as the catalog shows it: a JSON Schema document of what the hub sends, or "unknown".
const NamedInput = Schema.Struct({ name: Schema.String, input: Schema.Unknown });

/** What `list_actions` answers: the app's catalog as its attachment sent it. */
export const ActionsAnswer = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ name: Schema.String, operations: Schema.Array(NamedInput) })),
  workflows: Schema.Array(NamedInput),
});

/** Why `list_actions` could not answer, from the owner's hub. */
export const ActionsFailure = Schema.Union([RuntimeNotFound, CatalogNotSent]);

/** What `read_state` answers. */
export const StateAnswer = Schema.Struct({ instances: Schema.Array(Schema.JsonObject) });

/** What `read_node` answers. */
export const NodeAnswer = Schema.JsonObject;

/** What `read_events` answers. */
export const EventsAnswer = Schema.Struct({
  events: Schema.Array(Schema.Unknown),
  lastIndex: Schema.Int,
  fill: Schema.Int,
  dropped: Schema.Int,
});

/** What `search_log` answers: each record with its `index`, its `kind`, and the record. */
export const LogAnswer = Schema.Struct({
  records: Schema.Array(Schema.Unknown),
  fill: Schema.Int,
  dropped: Schema.Int,
});

/**
 * What a write tool answers: how the action ended (`Done`, `Success` with a `value`, or `Failure`
 * with an `error` and its `report` id), and where to read what it did from: events after
 * records of the log, events among them, after `afterIndex`.
 */
export const ActAnswer = Schema.Struct({
  outcome: Schema.Unknown,
  afterIndex: Schema.Int,
});

/** Why a write tool could not act, from the owner's hub. */
export const ActFailure = Schema.Union([
  RuntimeNotFound,
  RuntimeDetached,
  AnswerTimedOut,
  ActionRefused,
]);

/** What `read_sorus_snapshot` answers: the app's declared Sorus state now, encoded. */
export const SorusAnswer = Schema.Struct({ snapshot: Schema.Unknown });

/** Why `read_sorus_snapshot` could not answer, from the owner's hub. */
export const SorusFailure = Schema.Union([
  RuntimeNotFound,
  RuntimeDetached,
  AnswerTimedOut,
  SorusNotDeclared,
]);

/** Why `read_state` could not answer, from the owner's hub. */
export const StateFailure = Schema.Union([RuntimeNotFound, RuntimeDetached, AnswerTimedOut]);

/** Why `read_node` could not answer, from the owner's hub. */
export const NodeFailure = Schema.Union([
  RuntimeNotFound,
  RuntimeDetached,
  AnswerTimedOut,
  NodeNotFound,
]);

/** Why a follower could not read at all. */
export type FollowFailure = HubUnreachable | HubAnswerUnreadable;

/**
 * What `read_events` and `read_timeline` take. Each filter that is given keeps only the events
 * whose field of that name equals it, so an event without the field, such as a workflow's event
 * under `node`, is left out; `afterIndex` and `limit` then apply to what the filters kept.
 */
export interface EventsQuery {
  readonly runtime: string;
  readonly limit?: number;
  readonly afterIndex?: number;
  readonly tag?: string;
  readonly node?: string;
  readonly keyText?: string;
  readonly incarnation?: number;
  readonly job?: number;
}

// Each filter of a query and the event field it reads; the event's tag is its `_tag`.
const filterFields = [
  ["tag", "_tag"],
  ["node", "node"],
  ["keyText", "keyText"],
  ["incarnation", "incarnation"],
  ["job", "job"],
] as const;

// Whether `event` carries every value the query's filters name. An event is read as plain fields,
// so a tag the hub has never heard of is filtered like any other.
const matches = (query: EventsQuery, event: ArrivedEvent): boolean =>
  filterFields.every(([filter, field]) => {
    const wanted = query[filter];
    return wanted === undefined || Reflect.get(event, field) === wanted;
  });

/**
 * What `search_log` takes. Each filter that is given keeps only the records that carry it, so a
 * record of a kind without that field is left out: `code` keeps reports only, and `level` log
 * lines only. `node` and `incarnation` read an event's own fields, a report's `node`, a log
 * line's `frond.node` and `frond.incarnation` annotations, and each source a write changed. `text` keeps the records whose JSON holds
 * it, ignoring case. `afterIndex` and `limit` then apply to what the filters kept.
 */
export interface LogQuery {
  readonly runtime: string;
  readonly kind?: typeof LogKind.Type;
  readonly text?: string;
  readonly node?: string;
  readonly incarnation?: number;
  readonly code?: string;
  readonly level?: string;
  readonly afterIndex?: number;
  readonly limit?: number;
}

interface RecordPlace {
  readonly node?: unknown;
  readonly incarnation?: unknown;
}

// The node names and incarnations a record names, read from wherever its kind keeps them: one
// for every kind but a write, which may change the sources of several instances.
const placesOf = (record: LogRecord): ReadonlyArray<RecordPlace> => {
  switch (record.kind) {
    case "event":
      return [
        {
          node: Reflect.get(record.event, "node"),
          incarnation: Reflect.get(record.event, "incarnation"),
        },
      ];
    case "report":
      return [{ node: record.report.node?.name, incarnation: record.report.node?.incarnation }];
    case "log":
      return [
        {
          node: record.log.annotations["frond.node"],
          incarnation: record.log.annotations["frond.incarnation"],
        },
      ];
    case "write":
      return [record.write.boxes, record.write.collections, record.write.atoms].flatMap((sources) =>
        sources.flatMap(({ places }) => places)
      );
  }
};

const logMatches = (query: LogQuery, record: LogRecord): boolean => {
  const { kind, text, node, incarnation, code, level } = query;
  if (kind !== undefined && record.kind !== kind) {
    return false;
  }
  const isPlaced = (place: RecordPlace) =>
    (node === undefined || place.node === node) &&
    (incarnation === undefined || place.incarnation === incarnation);
  const isPlaceAsked = node !== undefined || incarnation !== undefined;
  if (isPlaceAsked && !placesOf(record).some(isPlaced)) {
    return false;
  }
  if (code !== undefined && (record.kind !== "report" || record.report.code !== code)) {
    return false;
  }
  if (
    level !== undefined &&
    (record.kind !== "log" || record.log.level.toLowerCase() !== level.toLowerCase())
  ) {
    return false;
  }
  return text === undefined || JSON.stringify(record).toLowerCase().includes(text.toLowerCase());
};

/** The reads and the action; see the module comment. */
export interface HubReads {
  readonly listActions: (input: {
    readonly runtime: string;
  }) => Effect.Effect<typeof ActionsAnswer.Type, typeof ActionsFailure.Type | FollowFailure>;
  readonly listRuntimes: () => Effect.Effect<typeof RuntimesAnswer.Type, FollowFailure>;
  readonly readState: (input: {
    readonly runtime: string;
  }) => Effect.Effect<typeof StateAnswer.Type, typeof StateFailure.Type | FollowFailure>;
  readonly readNode: (input: {
    readonly runtime: string;
    readonly node: string;
    readonly keyText: string;
    readonly sorus?: typeof SorusDetail.Type;
  }) => Effect.Effect<typeof NodeAnswer.Type, typeof NodeFailure.Type | FollowFailure>;
  readonly readEvents: (
    input: EventsQuery
  ) => Effect.Effect<typeof EventsAnswer.Type, RuntimeNotFound | FollowFailure>;
  readonly searchLog: (
    query: LogQuery
  ) => Effect.Effect<typeof LogAnswer.Type, RuntimeNotFound | FollowFailure>;
  readonly readSorus: (input: {
    readonly runtime: string;
  }) => Effect.Effect<typeof SorusAnswer.Type, typeof SorusFailure.Type | FollowFailure>;
  readonly act: (input: {
    readonly runtime: string;
    readonly runtimeId: string;
    readonly action: Protocol.Action;
  }) => Effect.Effect<typeof ActAnswer.Type, typeof ActFailure.Type | FollowFailure>;
}

// The fields of an entry `read_state` keeps: who the instance is and where it stands, and none of
// the app's values, which `read_node` reads one instance at a time.
const stateFields = [
  "node",
  "keyText",
  "key",
  "incarnation",
  "state",
  "call",
  "live",
  "busy",
  "landedAt",
  "revision",
  "validity",
  "dependencies",
] as const;

type Entry = { readonly [key: string]: Encoded };

// An entry the attachment sent is an object; anything else in the list is not an instance.
const isEntry = (entry: Encoded): entry is Entry =>
  typeof entry === "object" && entry !== null && !Array.isArray(entry);

const withoutValues = (entry: Entry): Entry => {
  const kept: Record<string, Encoded> = {};
  for (const field of stateFields) {
    const value = entry[field];
    if (value !== undefined) {
      kept[field] = value;
    }
  }
  return kept;
};

/** The owner's reads, answered from the hub it holds. */
export const localReads = (hub: Hub): HubReads => ({
  listActions: ({ runtime }) =>
    Effect.flatMap(hub.catalog(runtime), (catalog) =>
      catalog === undefined
        ? Effect.fail(
            new CatalogNotSent({
              message:
                `Runtime "${runtime}" attached with a devtools from before catalogs, so it ` +
                "sent none: list_runtimes names the classes it offered in `actions`.",
            })
          )
        : Effect.succeed(catalog)
    ),
  listRuntimes: () => Effect.sync(() => ({ ringSize: hub.ringSize, runtimes: hub.runtimes() })),
  readState: ({ runtime }) =>
    Effect.map(hub.snapshot(runtime), (entries) => ({
      instances: entries.filter(isEntry).map(withoutValues),
    })),
  readNode: ({ runtime, node, keyText, sorus }) =>
    Effect.flatMap(hub.snapshot(runtime, sorus === "deep"), (entries) => {
      const found = entries
        .filter(isEntry)
        .find((entry) => entry["node"] === node && entry["keyText"] === keyText);
      if (found === undefined) {
        return Effect.fail(
          new NodeNotFound({
            message:
              `Runtime "${runtime}" has no instance of node ${node} with key text ` +
              `${JSON.stringify(keyText)}. Call read_state for the instances it has.`,
          })
        );
      }
      // The operations the instance's class offers, with what each takes, when the catalog names
      // one offered class by that name: two classes that declare one name cannot be told apart.
      return Effect.map(
        Effect.orElseSucceed(hub.catalog(runtime), () => undefined),
        (catalog) => {
          const offered = catalog?.nodes.filter((each) => each.name === node) ?? [];
          const [only] = offered;
          return offered.length === 1 && only !== undefined
            ? { ...found, operations: only.operations as unknown as Encoded }
            : found;
        }
      );
    }),
  readEvents: (query) =>
    Effect.map(hub.log(query.runtime), ({ records, fill, dropped }) => {
      const { limit = defaultEventLimit, afterIndex } = query;
      // The cursor is the record's index, not the event's `seq`: a runtime that takes the name
      // after another numbers its events from 1 again, and the index keeps counting.
      const events = records.flatMap((record) =>
        record.kind === "event" &&
        (afterIndex === undefined || record.index > afterIndex) &&
        matches(query, record.event)
          ? [record.event]
          : []
      );
      const lastIndex = records.at(-1)?.index ?? afterIndex ?? 0;
      return { events: limit === 0 ? [] : events.slice(-limit), lastIndex, fill, dropped };
    }),
  readSorus: ({ runtime }) => Effect.map(hub.sorus(runtime), (snapshot) => ({ snapshot })),
  act: ({ runtime, runtimeId, action }) => {
    // An instance read from one runtime is not the instance of the same node and key in another
    // that took the name after a reload, so an action aimed at the old one is refused. With no
    // runtime attached under the name, as in a replay, the hub answers that it is detached.
    const attached = hub.runtimes().find((each) => each.runtime === runtime);
    if (attached?.attached === true && attached.runtimeId !== runtimeId) {
      return Effect.fail(
        new ActionRefused({
          reason: "RuntimeReplaced",
          message:
            `Runtime "${runtime}" is now runtime ${attached.runtimeId}, not ${runtimeId}. Call ` +
            "list_runtimes and read_state again for its instances.",
        })
      );
    }
    const acted = Effect.flatMap(hub.act(runtime, action), ({ outcome, afterIndex }) =>
      outcome._tag === "Refused"
        ? Effect.fail(new ActionRefused({ reason: outcome.reason, message: outcome.message }))
        : Effect.succeed({ outcome, afterIndex })
    );
    if (action._tag !== "OpenNode" && action._tag !== "RunWorkflow") {
      return acted;
    }
    // An attachment that sent no catalog comes from before these actions and would ignore the
    // request, so the hub answers for it at once.
    return Effect.flatMap(
      Effect.orElseSucceed(hub.catalog(runtime), () => null),
      (catalog) =>
        catalog === undefined
          ? Effect.fail(
              new ActionRefused({
                reason: "ActionUnsupported",
                message:
                  `Runtime "${runtime}" attached with a devtools from before open_node and ` +
                  "run_workflow, so it cannot take them.",
              })
            )
          : acted
    );
  },
  searchLog: (query) =>
    Effect.map(hub.log(query.runtime), ({ records, fill, dropped }) => {
      const { limit = defaultEventLimit, afterIndex } = query;
      const kept = records.filter(
        (record) =>
          (afterIndex === undefined || record.index > afterIndex) && logMatches(query, record)
      );
      return { records: limit === 0 ? [] : kept.slice(-limit), fill, dropped };
    }),
});
