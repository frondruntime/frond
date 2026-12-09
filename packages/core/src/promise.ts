// The promise face: runs a handle's read, call or refresh, or any Effect built from them, to an
// `Outcome`, so code outside Effect awaits a value it switches on, typed by the failures the Effect
// can answer. The promise never rejects: whatever ends the run is one of the outcome's cases. The
// other way in, `fromPromise` turns a promise call into an Effect a body yields.
import { Cause, Data, Effect, Exit } from "effect";
import type { Outcome } from "./outcome";
import { fileAlso } from "./report";
import type { ReadError } from "./runtime/answer";

/** How `runEffect` runs. */
export interface RunEffectOptions {
  /** Interrupts the run when it aborts; the run then answers `Interrupted` with `Aborted`. */
  readonly signal?: AbortSignal;
}

// A failure the Effect answered is read as its `ReadError`, and a failure wins over a defect beside
// it. A cause with no failure is an interruption alone, the signal's, or a defect the Effect itself
// died of.
const outcomeOf = <A, E>(exit: Exit.Exit<A, ReadError<E>>): Outcome<A, E> => {
  if (Exit.isSuccess(exit)) {
    return { _tag: "Success", value: exit.value };
  }
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "Some") {
    // The outcome answers the occurrence its error did, so it finds the same report.
    const answered = answerOf(error.value);
    fileAlso(answered, error.value);
    return answered;
  }
  return Cause.hasInterruptsOnly(exit.cause)
    ? { _tag: "Interrupted", reason: "Aborted" }
    : { _tag: "Defect", defect: Cause.squash(exit.cause) };
};

const answerOf = <E>(error: ReadError<E>): Outcome<never, E> => {
  switch (error._tag) {
    case "Failed":
      return { _tag: "Failure", error: error.failure };
    case "Defect":
      return { _tag: "Defect", defect: error.defect };
    case "Interrupted":
      return { _tag: "Interrupted", reason: error.reason };
  }
};

/**
 * Runs `effect` and answers how it ended: `Success` with its value, `Failure` with a failure it
 * declared, `Defect` with what it died of, or `Interrupted` with the reason. Never rejects.
 */
export const runEffect = <A, E>(
  effect: Effect.Effect<A, ReadError<E>>,
  options?: RunEffectOptions
): Promise<Outcome<A, E>> =>
  Effect.runPromiseExit(effect, { signal: options?.signal }).then(outcomeOf);

let construct: <Tag extends string>(tag: Tag, cause: unknown) => PromiseError<Tag>;

/**
 * How a `fromPromise` call failed: its `_tag` is the caller's tag, so `Frond.Failure.classify` and
 * `Effect.catchTag` read it, its message is the tag alone, and its `cause` is what the promise
 * rejected with or `run` threw, which a report walks as a cause and never sends as a field. Only
 * `fromPromise` builds one.
 */
export class PromiseError<Tag extends string> extends Data.Error<{
  readonly message: string;
  readonly cause: unknown;
}> {
  // The tag is the caller's literal, which a `Data.TaggedError` class, fixed to one tag, cannot name.
  readonly _tag: Tag;

  private constructor(tag: Tag, cause: unknown) {
    super({ message: tag, cause });
    this._tag = tag;
  }

  static {
    construct = (tag, cause) => new PromiseError(tag, cause);
  }
}

/**
 * `run`'s promise as an Effect, which fails with a `PromiseError` of `tag` when the promise rejects
 * or `run` throws. Interruption aborts `run`'s signal.
 */
export const fromPromise = <Tag extends string, A>(
  tag: Tag,
  run: (signal: AbortSignal) => PromiseLike<A>
): Effect.Effect<A, PromiseError<Tag>> =>
  // Effect hands the signal only to a function whose `length` is not 0, which a rest-parameter or
  // defaulted `run` reads as, so the wrapper declares the parameter for it.
  Effect.tryPromise({ try: (signal) => run(signal), catch: (cause) => construct(tag, cause) });
