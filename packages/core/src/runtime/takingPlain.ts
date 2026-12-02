// Takes a caller's plain data in its canonical form before a runtime effect runs on it.
import { Effect } from "effect";
import { type Canonical, canonicalOf, type PlainKind } from "../key";

/**
 * Answers what `then` makes of `value`, plain data of `kind`, in its canonical form, or of
 * `undefined` for no value. A value that is not plain data dies with its `TypeError` before `then`
 * runs, so the caller's bug answers the same whatever state the node or the runtime is in.
 */
export const takingPlain = <A, E>(
  kind: PlainKind,
  value: unknown,
  then: (taken: Canonical | undefined) => Effect.Effect<A, E>
): Effect.Effect<A, E> => {
  let taken: Canonical | undefined;
  try {
    taken = value === undefined ? undefined : canonicalOf(kind, value);
  } catch (error) {
    return Effect.die(error);
  }
  return then(taken);
};

// Each opaque input's text, made the first time it is called with, for a value held by identity:
// the same object, function or symbol joins itself, and any other, however alike, never does.
const opaqueTexts = new WeakMap<WeakKey, string>();
let opaques = 0;

/**
 * The canonical form of an input that is not plain data: the value itself. A primitive, such as
 * `5n` or `NaN`, is compared by its value, as plain data is; anything else by identity.
 */
const opaqueOf = (value: unknown): Canonical => {
  // Each text starts with a character no plain data's text does, so it never meets one.
  if (typeof value === "symbol") {
    const shared = Symbol.keyFor(value);
    if (shared !== undefined) {
      return { text: `\u0000opaque-symbol:${shared}`, value };
    }
  } else if (typeof value !== "object" && typeof value !== "function") {
    return { text: `\u0000opaque-${typeof value}:${String(value)}`, value };
  }
  const key = value as WeakKey;
  const known = opaqueTexts.get(key);
  if (known !== undefined) {
    return { text: known, value };
  }
  opaques += 1;
  const text = `\u0000opaque:${opaques}`;
  opaqueTexts.set(key, text);
  return { text, value };
};

/**
 * Answers what `then` makes of an operation's input in its canonical form, or of `undefined` for
 * no input. Plain data is taken as a frozen copy, compared by its text; any other value, such as a
 * `Blob` or a callback, is the caller's own value, which the body runs with as it is and which is
 * compared by identity, so only a call with the same object joins it.
 */
export const takingInput = <A, E>(
  input: unknown,
  then: (taken: Canonical | undefined) => Effect.Effect<A, E>
): Effect.Effect<A, E> => {
  if (input === undefined) {
    return then(undefined);
  }
  let taken: Canonical;
  try {
    taken = canonicalOf("input", input);
  } catch {
    taken = opaqueOf(input);
  }
  return then(taken);
};
