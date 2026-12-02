// How a piece of work ended, as a value: what `runEffect` answers, and what a consumer turns into a
// throw on purpose with `getOrThrow`, as the React adapter does for a render.
import type { InterruptReason } from "./interruption/interruptReason";

/**
 * How work ended: its value, a failure it declared, what it died of, or the reason it was
 * interrupted.
 */
export type Outcome<A, E> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown }
  | { readonly _tag: "Interrupted"; readonly reason: InterruptReason };

/** An outcome that is not `Success`. */
type Unsuccessful<E> = Exclude<Outcome<never, E>, { readonly _tag: "Success" }>;

const messageOf = <E>(outcome: Unsuccessful<E>): string => {
  switch (outcome._tag) {
    case "Failure":
      return "Failed";
    case "Defect":
      return "Defect";
    case "Interrupted":
      return `Interrupted: ${outcome.reason}`;
  }
};

// A failure's error or a defect's defect is the thrown error's cause; an interruption has none.
const causeOf = <E>(outcome: Unsuccessful<E>): ErrorOptions | undefined => {
  switch (outcome._tag) {
    case "Failure":
      return { cause: outcome.error };
    case "Defect":
      return { cause: outcome.defect };
    case "Interrupted":
      return undefined;
  }
};

/** What `getOrThrow` throws: an `Error` that carries the outcome, so a catch can read it back. */
class FrondError<E> extends Error {
  override readonly name = "FrondError";
  readonly outcome: Unsuccessful<E>;

  constructor(outcome: Unsuccessful<E>) {
    super(messageOf(outcome), causeOf(outcome));
    this.outcome = outcome;
  }
}

/**
 * Answers the value of a `Success`. Throws on purpose for anything else: an `Error` whose
 * `outcome` is the outcome it was handed, with a `Failure`'s error or a `Defect`'s defect as its
 * `cause`.
 */
export const getOrThrow = <A, E>(outcome: Outcome<A, E>): A => {
  if (outcome._tag === "Success") {
    return outcome.value;
  }
  throw new FrondError(outcome);
};

type AnyOutcome = Outcome<unknown, unknown>;

/** What `all` takes: the inputs `Effect.all` takes, an iterable or a string-keyed record. */
type Outcomes = Iterable<AnyOutcome> | Readonly<Record<string, AnyOutcome>>;

/** The value of a member's `Success`. */
type ValueOf<Member> = Member extends { readonly _tag: "Success"; readonly value: infer A }
  ? A
  : never;

/** The error of a member's `Failure`. */
type ErrorOf<Member> = Member extends { readonly _tag: "Failure"; readonly error: infer E }
  ? E
  : never;

/** What `all` answers for `Input`: its values in the same shape, and the union of its errors. */
export type All<Input> = [Input] extends [ReadonlyArray<AnyOutcome>]
  ? Outcome<
      { readonly [Position in keyof Input]: ValueOf<Input[Position]> },
      ErrorOf<Input[number]>
    >
  : [Input] extends [Iterable<infer Member>]
    ? Outcome<ReadonlyArray<ValueOf<Member>>, ErrorOf<Member>>
    : Outcome<{ readonly [Key in keyof Input]: ValueOf<Input[Key]> }, ErrorOf<Input[keyof Input]>>;

const isIterable = (input: Outcomes): input is Iterable<AnyOutcome> => Symbol.iterator in input;

/**
 * Collects a tuple, an iterable, or a string-keyed record of outcomes: the first member that is
 * not a `Success`, in input order and key order for a record, whatever its tag, or else a
 * `Success` of their values in the same shape. Empty input is a `Success`.
 */
export function all<const Input extends Outcomes>(input: Input): All<Input>;
export function all(input: Outcomes): AnyOutcome {
  // An iterable is read one member at a time, so the first non-success ends the read.
  const outcomes = isIterable(input) ? input : Object.values(input);
  const values: Array<unknown> = [];
  for (const outcome of outcomes) {
    if (outcome._tag !== "Success") {
      return outcome;
    }
    values.push(outcome.value);
  }
  if (isIterable(input)) {
    return { _tag: "Success", value: values };
  }
  const keys = Object.keys(input);
  return {
    _tag: "Success",
    value: Object.fromEntries(keys.map((key, position) => [key, values[position]])),
  };
}
