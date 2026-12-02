// How a runtime builds its reports: once per occurrence, where the work that met the failure or
// defect ended, classified by the body's `failures` entry for the failure's tag, else its
// `default`, else `{ recovery: "unknown", report: "report" }`. A defect is always `report`, with
// an unknown recovery. A `silent` failure builds nothing, and is marked so work that meets it again
// builds nothing either. Each report is handed to the runtime's reporters once, when it is built:
// a `report`-class one to every reporter, an `expected` one only to those that ask for it.
//
// The sources are an acquire, a call and a refresh, answered to their readers and callers; a live
// body's defect and a finalizer's, which no call answers; and a workflow program and its recover.
//
// Work that met an occurrence already filed is answered with that report rather than a new one: a
// dependent whose acquire failed with `DependencyFailed` (its read files the dependency's report
// under the `DependencyFailed` it makes), work that ends with a call's answer, and a recover that
// ends with what its program ended with.
import { Cause, type Clock, Exit, type Tracer } from "effect";
import type { Exit as JobExit } from "../kernel/cell";
import type { DefaultEntry, FailureEntry, FailureMap } from "../operation";
import { fileAlso, fileFor, isFiled, type Report, type WorkKind } from "../report";
import { causeChainOf, tagOf } from "../reportCause";
import { asFault, type Fault, type ReadError } from "./answer";

/** Where an instance's occurrence happened, as the work that met it knows it. */
export interface Occurrence {
  readonly kind: WorkKind;
  readonly job: number | null;
  /** A call's name: an operation's, or `refresh`. */
  readonly call: string | null;
  /** A live body's run. */
  readonly run: number | null;
  readonly incarnation: number;
  /** The body's `failures` map; none for work that declares none, such as an acquire. */
  readonly failures: FailureMap | undefined;
  /** The span the work ran in, if the runtime opened one. */
  readonly span: Tracer.AnySpan | undefined;
}

/** How one instance's work files its reports. */
export interface InstanceReports {
  /** Files the report of an acquire, a call or a refresh that ended in `settled`. */
  readonly settled: (
    settled: JobExit,
    exit: Exit.Exit<unknown, unknown>,
    occurrence: Occurrence
  ) => void;
  /** Files the report of a defect no call answers: a live body's or a finalizer's. */
  readonly died: (defect: unknown, occurrence: Occurrence) => void;
  /**
   * Files, once, the report of a call that ended with `exit`, an interruption alone that its
   * callers are answered with as a defect, since the body interrupted itself.
   */
  readonly interrupted: (exit: Exit.Exit<unknown, unknown>) => void;
}

/** The reports of an instance no runtime made: it files none. */
export const noReports: InstanceReports = {
  settled: () => undefined,
  died: () => undefined,
  interrupted: () => undefined,
};

/** How a runtime's workflow runs file their reports. */
export interface WorkflowReports {
  /** Files the report of a program or a recover that ended with `exit`. */
  readonly ended: (
    exit: Exit.Exit<unknown, unknown>,
    kind: "workflow" | "recover",
    workflow: string,
    run: number,
    span: Tracer.AnySpan | undefined,
    /** For a recover, the program's exit it was handed the cause of. */
    program?: Exit.Exit<unknown, unknown>
  ) => void;
}

/** The workflow reports of a runtime that files none. */
export const noWorkflowReports: WorkflowReports = { ended: () => undefined };

const unclassified: DefaultEntry = { recovery: "unknown", report: "report" };

const entryFor = (
  failures: FailureMap | undefined,
  tag: string | undefined
): FailureEntry<string> | DefaultEntry =>
  (tag === undefined ? undefined : failures?.[tag]) ?? failures?.["default"] ?? unclassified;

/** Where a report places its occurrence, beside its fault. */
interface Place {
  readonly node: Report["node"];
  readonly workflow: Report["workflow"];
  readonly kind: WorkKind;
  readonly job: number | null;
  readonly call: string | null;
  readonly run: number | null;
  readonly failures: FailureMap | undefined;
  readonly span: Tracer.AnySpan | undefined;
}

/**
 * The `_tag` of an app's failure, or none when reading it throws: the value is the author's, and
 * building its report must never keep its call from settling.
 */
const readTag = (failure: unknown): string | undefined => {
  try {
    return tagOf(failure);
  } catch {
    return undefined;
  }
};

/**
 * Counts one runtime's reports and makes the filing of its instances and its workflow runs; each
 * `report`-class report is handed to `deliver` once, as it is built.
 */
export const makeReports = (
  runtime: string,
  clock: Clock.Clock,
  deliver: (report: Report) => void
) => {
  let made = 0;

  // The report of `fault`, or `"silent"` for a failure its entry silences.
  const build = (fault: Fault, place: Place): Report | "silent" => {
    const failed = fault._tag === "Failed";
    const tag = failed ? readTag(fault.failure) : undefined;
    const entry: FailureEntry<string> | DefaultEntry = failed
      ? entryFor(place.failures, tag)
      : unclassified;
    if (entry.report === "silent") {
      return "silent";
    }
    const code = failed ? (tag ?? "frond/failure") : "frond/defect";
    const chain = failed
      ? causeChainOf(fault.failure, place.failures)
      : causeChainOf(fault.defect, undefined);
    made += 1;
    const { span } = place;
    const report: Report = {
      id: `${runtime}:${made}`,
      code,
      outcome: failed ? "Failure" : "Defect",
      recovery: entry.recovery,
      report: entry.report,
      runtime,
      node: place.node,
      work: { kind: place.kind, call: place.call, run: place.run, job: place.job },
      workflow: place.workflow,
      cause: chain.entries,
      truncated: chain.truncated,
      fingerprint: [
        code,
        entry.group ?? place.node?.name ?? place.workflow?.name ?? "",
        place.kind,
      ].join("|"),
      trace: span === undefined ? null : { traceId: span.traceId, spanId: span.spanId },
      at: clock.currentTimeMillisUnsafe(),
    };
    deliver(report);
    return report;
  };

  // Where each call that ended with an interruption alone ran: whether a caller is answered
  // with it is the kernel's call, known when the first is answered. Each exit is one call's, so
  // one table serves every instance.
  const interruptedAt = new WeakMap<object, Occurrence>();

  // The reports of the `instance`th instance, made of the node `node`, with methods written once
  // for every instance.
  class Filed implements InstanceReports {
    readonly #node: string;
    readonly #instance: number;

    constructor(node: string, instance: number) {
      this.#node = node;
      this.#instance = instance;
    }

    #placed(occurrence: Occurrence): Place {
      return {
        node: { name: this.#node, instance: this.#instance, incarnation: occurrence.incarnation },
        workflow: null,
        kind: occurrence.kind,
        job: occurrence.job,
        call: occurrence.call,
        run: occurrence.run,
        failures: occurrence.failures,
        span: occurrence.span,
      };
    }

    settled(settled: JobExit, exit: Exit.Exit<unknown, unknown>, occurrence: Occurrence): void {
      if (settled._tag === "Interrupted") {
        interruptedAt.set(exit, occurrence);
        return;
      }
      if (settled._tag !== "Failure") {
        return;
      }
      const fault = asFault(settled.failure);
      // Only objects the runtime made are filed, so a filed value is an occurrence met again:
      // the fault itself, when a body forwarded a defect it was answered, or what it holds.
      const met = isFiled(fault) ? fault : fault._tag === "Failed" ? fault.failure : fault.defect;
      if (isFiled(met)) {
        fileAlso(fault, met);
        fileAlso(exit, met);
        return;
      }
      const report = build(fault, this.#placed(occurrence));
      fileFor(fault, report);
      // The exit was made for this occurrence, and every caller's fault is made from it.
      fileFor(exit, report);
    }

    died(defect: unknown, occurrence: Occurrence): void {
      build({ _tag: "Defect", defect }, this.#placed(occurrence));
    }

    interrupted(exit: Exit.Exit<unknown, unknown>): void {
      const occurrence = interruptedAt.get(exit);
      if (occurrence === undefined || Exit.isSuccess(exit)) {
        return;
      }
      interruptedAt.delete(exit);
      const report = build(
        { _tag: "Defect", defect: Cause.squash(exit.cause) },
        this.#placed(occurrence)
      );
      fileFor(exit, report);
    }
  }

  /** Files the reports of the `instance`th instance, made of the node `node`. */
  const instanceOf = (node: string, instance: number): InstanceReports => new Filed(node, instance);

  const workflows: WorkflowReports = {
    ended: (exit, kind, workflow, run, span, program) => {
      if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
        return;
      }
      // A recover that ends with what its program ended with met that occurrence again.
      if (
        program !== undefined &&
        Exit.isFailure(program) &&
        Object.is(Cause.squash(exit.cause), Cause.squash(program.cause))
      ) {
        fileAlso(exit, program);
        return;
      }
      const error = Cause.findErrorOption(exit.cause);
      const value = error._tag === "Some" ? error.value : undefined;
      // A call's failure or defect the program ended with was filed where the call ended.
      if (isFiled(value)) {
        fileAlso(exit, value);
        return;
      }
      const fault = faultOf(kind, value, exit.cause);
      if (fault === undefined) {
        return;
      }
      const report = build(fault, {
        node: null,
        workflow: { name: workflow, run },
        kind,
        job: null,
        call: null,
        run: null,
        failures: undefined,
        span,
      });
      fileFor(exit, report);
    },
  };

  return { instanceOf, workflows };
};

// A program fails with a `ReadError`, so its own failure is a `Failed` it wrote and its own defect
// what it died of; a recover fails with any value, which is its failure as it is.
const faultOf = (
  kind: "workflow" | "recover",
  value: unknown,
  cause: Cause.Cause<unknown>
): Fault | undefined => {
  if (value === undefined) {
    return { _tag: "Defect", defect: Cause.squash(cause) };
  }
  if (kind === "recover") {
    return { _tag: "Failed", failure: value };
  }
  const error = value as ReadError;
  switch (error._tag) {
    case "Failed":
      return { _tag: "Failed", failure: error.failure };
    case "Defect":
      return { _tag: "Defect", defect: error.defect };
    case "Interrupted":
      return undefined;
  }
};
