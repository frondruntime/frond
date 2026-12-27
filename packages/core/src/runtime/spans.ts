// The spans of one runtime's work, and the id that tells runtimes apart.
//
// Each acquire, call body, live run, close, workflow program and recover runs inside one span,
// opened with `Effect.withSpan` in the fiber that runs the work, so the tracer in the context the
// runtime was started in owns it. A span carries the runtime's id and the ids its work's events
// carry. A span ends without its work's success value, which may hold node data.
//
// Work fibers are forked in the context the runtime captured when it started, so a span that took
// the span current there would hang every piece of work off the host's start. An acquire, a live
// run, a close, a workflow program and a recover are roots; a call is a child of the span that was
// current where it was made, when there was one, and a root otherwise.
//
// A runtime started in a context that holds only Effect's default tracer opens no span at all,
// since nothing reads one there and each still costs its making.
//
// Either way, a log line the work writes carries the same ids as log annotations, so a line an
// author's body logs can be told apart by node, incarnation and work with no tracer present. Like
// a span, it never carries the instance's key, which may hold an app's data.
//
// A tracer is trusted as Effect trusts it: one whose span methods throw fails the work its span
// wraps as a defect, as it fails any `Effect.withSpan` of the app's own, and a throw while a
// close's span ends leaves that node closing. An acquire's span covers its wait for dependencies
// too, as its event pair does.
//
// A span captures no stack trace: it would always name this module, never the author's code, and
// building one costs more than the span itself.
import { Context, Effect, Tracer } from "effect";

/** Wraps one piece of an instance's work in its span, and annotates its log lines. */
export interface Spans {
  /** Whether a span is opened: false when the runtime has no tracer or no runtime made it. */
  readonly opens: boolean;
  readonly acquire: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    incarnation: number,
    job: number
  ) => Effect.Effect<A, E, R>;
  /** `parent` is the span current where the call was made, if any. */
  readonly call: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    incarnation: number,
    job: number,
    call: string,
    parent: Tracer.AnySpan | undefined
  ) => Effect.Effect<A, E, R>;
  readonly live: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    incarnation: number,
    run: number
  ) => Effect.Effect<A, E, R>;
  readonly close: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    incarnation: number,
    job: number
  ) => Effect.Effect<A, E, R>;
}

/** The spans of an instance no runtime made, or of a runtime with no tracer: it opens none. */
export const noSpans: Spans = {
  opens: false,
  acquire: (effect) => effect,
  call: (effect) => effect,
  live: (effect) => effect,
  close: (effect) => effect,
};

/**
 * The ids that place one incarnation of an instance, under the names its spans and the log line of
 * a defect it reports both carry, so one search finds both.
 */
export type Where = (incarnation: number) => {
  readonly "frond.runtime.id": string;
  readonly "frond.node": string;
  readonly "frond.incarnation": number;
};

/** The ids of an instance of the node `node` in the runtime `runtimeId`; spans carry no key. */
export const whereOf =
  (runtimeId: string, node: string): Where =>
  (incarnation) => ({
    "frond.runtime.id": runtimeId,
    "frond.node": node,
    "frond.incarnation": incarnation,
  });

/** Keep the success value for the caller, outside the exit that the tracer may retain. */
const withSpanWithoutValue = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  name: string,
  options: Tracer.SpanOptions
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    let value: A;
    const work = Effect.map(effect, (result) => {
      value = result;
    });
    return Effect.map(Effect.withSpan(work, name, options), () => value);
  });

/**
 * Runs `effect` with `attributes` on its log lines, and inside the span `name` when `opens`. The
 * annotations go inside the span, so a span's own attributes are never read from them.
 */
const spanned = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  opens: boolean,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  parent?: Tracer.AnySpan | undefined
): Effect.Effect<A, E, R> => {
  const annotated = Effect.annotateLogs(effect, attributes);
  return opens
    ? withSpanWithoutValue(annotated, name, {
        ...(parent === undefined ? { root: true } : { parent }),
        captureStackTrace: false,
        attributes,
      })
    : annotated;
};

/** The spans of the instance that `at` places: its log annotations always, its spans when `opens`. */
export const spansOf = (at: Where, opens: boolean): Spans => ({
  opens,
  acquire: (effect, incarnation, job) =>
    spanned(effect, opens, "Frond.acquire", { ...at(incarnation), "frond.job": job }),
  call: (effect, incarnation, job, call, parent) =>
    spanned(
      effect,
      opens,
      "Frond.call",
      { ...at(incarnation), "frond.job": job, "frond.call": call },
      parent
    ),
  live: (effect, incarnation, run) =>
    spanned(effect, opens, "Frond.live", { ...at(incarnation), "frond.live.run": run }),
  close: (effect, incarnation, job) =>
    spanned(effect, opens, "Frond.close", { ...at(incarnation), "frond.job": job }),
});

/** Wraps a workflow run's program and its recover in their spans, and annotates their logs. */
export interface WorkflowSpans {
  /** Whether a span is opened: false when the runtime has no tracer. */
  readonly opens: boolean;
  readonly program: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    workflow: string,
    run: number
  ) => Effect.Effect<A, E, R>;
  readonly recover: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    workflow: string,
    run: number
  ) => Effect.Effect<A, E, R>;
}

/** The workflow spans of a runtime with no tracer: it opens none. */
export const noWorkflowSpans: WorkflowSpans = {
  opens: false,
  program: (effect) => effect,
  recover: (effect) => effect,
};

/**
 * The workflow spans of the runtime `runtimeId`. A run belongs to the runtime, not to its caller,
 * so its program's span is a root, and so is its recover's: each carries the workflow's name and
 * the run's ordinal, as its events do. A call whose body the program starts hangs off the program's
 * span; one that joins a body in flight hangs off the span of the caller that started it.
 */
export const workflowSpansOf = (runtimeId: string, opens: boolean): WorkflowSpans => {
  const span =
    (name: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>, workflow: string, run: number) =>
      spanned(effect, opens, name, {
        "frond.runtime.id": runtimeId,
        "frond.workflow": workflow,
        "frond.workflow.run": run,
      });
  return { opens, program: span("Frond.workflow"), recover: span("Frond.recover") };
};

/**
 * Runs `effect`, first handing `note` the span current where it starts: inside a span `spans`
 * opened, that span. Spans that open none note nothing, since the span current there is the host's.
 */
export const noteSpan = <A, E, R>(
  spans: Spans,
  note: (span: Tracer.AnySpan | undefined) => void,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  !spans.opens
    ? effect
    : Effect.withFiber((fiber) => {
        note(Context.getOrUndefined(fiber.context, Tracer.ParentSpan));
        return effect;
      });

/**
 * Answers what `then` makes of the span current on the calling fiber, if any: read where a call is
 * made, so its body's span, forked later in the runtime's context, can hang off it.
 */
export const withCallerSpan = <A, E>(
  then: (parent: Tracer.AnySpan | undefined) => Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.withFiber((fiber) => then(Context.getOrUndefined(fiber.context, Tracer.ParentSpan)));

/** How many runtimes this process has started, which numbers the next one's id. */
let started = 0;

// Three random bytes: from Web Crypto where it exists, else from `Math.random`, since they only
// tell runtimes apart and keep no secret.
const randomBytes = (): Uint8Array => {
  const bytes = new Uint8Array(3);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return bytes;
  }
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return bytes;
};

/** Mints a new runtime's id: `runtime_<n>_<6 hex>`, `n` counting this process's runtimes from 1. */
export const mintRuntimeId = (): string => {
  started += 1;
  const hex = Array.from(randomBytes(), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `runtime_${started}_${hex}`;
};
