// A failure report: one plain object per failure or defect, built where the work that met it
// ended, and handed to whatever tracker the host sends it to. Frond ships no vendor code: `toError`
// answers a standard `Error` and `tags` flat strings, which an exception tracker and a product
// analytics tool both take, and the report itself is plain data a host can send as an event.
//
// A report carries ids, declared names, its classification, and its cause chain: each entry's
// name, the fields its `failures` entry lists that hold plain values, its message, and its stack's
// own frame lines. The runtime puts no key, params, input, channel value or result in it, but a
// listed field or a message may hold what the author built from one, so keeping a secret out of
// those is the author's, as it is for any logged error; a
// field named like a credential is dropped even when listed, and a `Frond.Sensitive` is an object,
// so it is never a field.
//
// A report is filed under the objects the runtime made for its occurrence (the fault every reader
// and caller is answered with, the work's cause, and each `Outcome` the promise face answered with
// them), never under an author's error, which one body may fail with twice. The keys are weak, so a
// report lives as long as something that names it, and `from` needs no runtime.
import type { Effect } from "effect";
import type { Recovery, Reporting } from "./operation";
import type { Outcome } from "./outcome";

/** One entry of a report's cause chain: what a value was, never the value itself. */
export interface CauseEntry {
  /** The value's `_tag`, else its `Error` name, else `NonError`. */
  readonly name: string;
  /** The fields its `failures` entry lists that hold a string, number, boolean or `null`. */
  readonly fields?: Readonly<Record<string, string | number | boolean | null>>;
  /** Its message, or the string itself for a string; none when empty. */
  readonly message?: string;
  /** The frame lines of its stack, each as the engine wrote it; none for a value with no stack. */
  readonly frames: ReadonlyArray<string>;
}

/**
 * The kind of work a report's occurrence ended, the kinds the runtime's spans name: a refresh is a
 * call named `refresh`, as its events and spans name it.
 */
export type WorkKind = "acquire" | "call" | "live" | "close" | "workflow" | "recover";

/** One failure or defect, as a host sends it on; see the module comment. */
export interface Report {
  /** `<runtime id>:<n>`, `n` counting the runtime's reports from 1. */
  readonly id: string;
  /** The failure's tag, `frond/failure` for one with none, or `frond/defect`. */
  readonly code: string;
  readonly outcome: "Failure" | "Defect";
  /** Whether a new attempt the host starts can succeed, from the `failures` entry. */
  readonly recovery: Recovery;
  /**
   * `report` is delivered to every reporter; `expected` is filed, and delivered only to a reporter
   * that asks for expected reports.
   */
  readonly report: Exclude<Reporting, "silent">;
  /** The id of the runtime that ran the work. */
  readonly runtime: string;
  /** The node, its instance's ordinal and the incarnation, as its events and spans name them. */
  readonly node: {
    readonly name: string;
    readonly instance: number;
    readonly incarnation: number;
  } | null;
  /**
   * The work: its kind; a call's name, an operation's or `refresh`; a live body's run, as
   * `LiveStarted` and the `frond.live.run` span attribute count it; and the job that ran it.
   */
  readonly work: {
    readonly kind: WorkKind;
    readonly call: string | null;
    readonly run: number | null;
    readonly job: number | null;
  };
  /** The workflow and the run's ordinal, for a workflow program or recover. */
  readonly workflow: { readonly name: string; readonly run: number } | null;
  /** The cause chain, head first, root last. */
  readonly cause: ReadonlyArray<CauseEntry>;
  /** Whether the chain was cut at a cycle, at its cap, or at a value that threw when read. */
  readonly truncated: boolean;
  /**
   * The code, then the `failures` entry's group, else the node's name, else the workflow's, then
   * the work's kind, joined by `|`: no id, so one problem groups across runs and releases.
   */
  readonly fingerprint: string;
  /** The span the work ran in, when the runtime had a tracer of the host's. */
  readonly trace: { readonly traceId: string; readonly spanId: string } | null;
  /** When the work ended, in epoch milliseconds, from the runtime's Effect `Clock`. */
  readonly at: number;
}

/** A host's last pass over each string an exporter answers. */
export type Scrub = (text: string) => string;

/** What `toError` and `tags` take beside the report. */
export interface ExportOptions {
  readonly scrub?: Scrub;
}

// A silent failure is filed as known with no report, so work that meets it again, such as a
// workflow program that ends with it, files none of its own either.
const filed = new WeakMap<object, Report | "silent">();

const isKey = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function";

/** Files `report`, or a silent failure's mark, under `key`; a key filed once keeps its first. */
export const fileFor = (key: unknown, report: Report | "silent"): void => {
  if (isKey(key) && !filed.has(key)) {
    filed.set(key, report);
  }
};

/** The report filed under `key`, if any; never throws, whatever `key` is. */
export const filedFor = (key: unknown): Report | undefined => {
  const found = isKey(key) ? filed.get(key) : undefined;
  return found === "silent" ? undefined : found;
};

/** Whether a report or a silent failure's mark is filed under `key`. */
export const isFiled = (key: unknown): boolean => isKey(key) && filed.has(key);

/** Files under `key` what is filed under `from`, if anything. */
export const fileAlso = (key: unknown, from: unknown): void => {
  const found = isKey(from) ? filed.get(from) : undefined;
  if (found !== undefined) {
    fileFor(key, found);
  }
};

/**
 * The `Outcome` a failed `State` answers, filed under that state's report, so what
 * `Frond.Outcome.getOrThrow` throws for it finds the report too.
 */
export const outcomeOfState = <E>(
  state:
    | { readonly _tag: "Failed"; readonly failure: E }
    | { readonly _tag: "Defect"; readonly defect: unknown }
): Outcome<never, E> => {
  const outcome: Outcome<never, E> =
    state._tag === "Failed"
      ? { _tag: "Failure", error: state.failure }
      : { _tag: "Defect", defect: state.defect };
  fileAlso(outcome, state);
  return outcome;
};

/**
 * Receives each report a runtime delivers, `report`-class ones only unless it asks for `expected`
 * ones too, read from a queue of its own in a fiber of its own, as a sink reads events; its
 * failure, defect or throw is dropped where it is read.
 */
export interface Reporter {
  /** The reporter's name, for tools and messages. */
  readonly name: string;
  /**
   * How many reports the reporter's queue holds before it drops its oldest: a whole number, at
   * least 1. The default is 1024.
   */
  readonly capacity?: number;
  /**
   * Whether the reporter also receives `expected`-class reports, as a development tool that shows
   * every failure does. Left out, it receives `report`-class ones only, as a production tracker
   * should, so an expected failure never reaches one.
   */
  readonly expected?: boolean;
  readonly receive: (report: Report) => Effect.Effect<void, unknown>;
}

// What `Frond.Outcome.getOrThrow` throws carries the outcome it was handed.
const outcomeCarried = (value: unknown): unknown => {
  try {
    return value instanceof Error && "outcome" in value ? value.outcome : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The report of `answer`: a `ReadError` a read, call or refresh answered, an `Outcome` the promise
 * face answered, a failed `State` a handle holds, or what `getOrThrow` threw. `undefined` for a
 * success, an interruption, a silent failure, or a value no runtime answered. Never throws.
 */
export const from = (answer: unknown): Report | undefined =>
  filedFor(answer) ?? filedFor(outcomeCarried(answer));

const unchanged: Scrub = (text) => text;

const describedAs = (lead: string, entry: CauseEntry | undefined): string => {
  const values = Object.values(entry?.fields ?? {}).map(String);
  const withFields = values.length === 0 ? lead : `${lead} (${values.join(", ")})`;
  return entry?.message === undefined ? withFields : `${withFields}: ${entry.message}`;
};

// The stack is the header, then the entry's own frame lines, never one captured here, and the
// error keeps no property an engine adds where it is made, such as JavaScriptCore's `line`, which
// would name this module rather than the problem.
const errorOf = (
  name: string,
  message: string,
  frames: ReadonlyArray<string>,
  cause: Error | undefined,
  scrub: Scrub
): Error => {
  const error = new Error(scrub(message), cause === undefined ? undefined : { cause });
  for (const own of Reflect.ownKeys(error)) {
    if (own !== "message" && own !== "cause") {
      Reflect.deleteProperty(error, own);
    }
  }
  error.name = scrub(name);
  error.stack = scrub([`${name}: ${message}`, ...frames].join("\n"));
  return error;
};

/**
 * The standard `Error` `report` exports: named for its head cause, its message the code, the
 * head's listed field values and message, and where it happened; each deeper cause nests through
 * `cause`, root last. `scrub` runs last over every string.
 */
export const toError = (report: Report, options?: ExportOptions): Error => {
  const scrub = options?.scrub ?? unchanged;
  const [head, ...rest] = report.cause;
  const nested = rest.reduceRight<Error | undefined>(
    (cause, entry) =>
      errorOf(entry.name, describedAs(entry.name, entry), entry.frames, cause, scrub),
    undefined
  );
  const where = report.node?.name ?? report.workflow?.name;
  const described = describedAs(report.code, head);
  const message = where === undefined ? described : `${described} at ${where}`;
  return errorOf(head?.name ?? report.code, message, head?.frames ?? [], nested, scrub);
};

/**
 * The flat string tags `report` exports, each absent one left out: its ids, names, classification
 * and fingerprint, never a field value or a message. `scrub` runs last over every value.
 */
export const tags = (report: Report, options?: ExportOptions): Readonly<Record<string, string>> => {
  const scrub = options?.scrub ?? unchanged;
  const entries: ReadonlyArray<readonly [string, string | number | null | undefined]> = [
    ["frond.report.id", report.id],
    ["frond.runtime.id", report.runtime],
    ["frond.code", report.code],
    ["frond.outcome", report.outcome],
    ["frond.recovery", report.recovery],
    ["frond.report", report.report],
    ["frond.fingerprint", report.fingerprint],
    ["frond.node", report.node?.name],
    ["frond.instance", report.node?.instance],
    ["frond.incarnation", report.node?.incarnation],
    ["frond.work", report.work.kind],
    ["frond.call", report.work.call],
    ["frond.live.run", report.work.run],
    ["frond.job", report.work.job],
    ["frond.workflow", report.workflow?.name],
    ["frond.workflow.run", report.workflow?.run],
  ];
  return Object.fromEntries(
    entries.flatMap(([key, value]) =>
      value === null || value === undefined ? [] : [[key, scrub(String(value))] as const]
    )
  );
};
