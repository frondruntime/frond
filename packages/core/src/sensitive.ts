// A value sealed so it prints redacted: the 0.5 helper over Effect `Redacted`, kept as it was.
// A node keeps the sealed value in its result and unseals it only where it is used.
import { Redacted } from "effect";

/** A sealed value: it prints `<redacted>` and is read back only with `unseal`. */
export type Sensitive<T> = Redacted.Redacted<T>;

/** Seals a value. Keep the sealed value in a node's result, not the raw secret. */
export const seal = <T>(value: T): Sensitive<T> => Redacted.make(value);

/**
 * Reads a sealed value where it is used. Throws on purpose once the value was wiped, so a wiped
 * secret is never read as `undefined` and passed along.
 */
export const unseal = <T>(sealed: Sensitive<T>): T => {
  try {
    return Redacted.value(sealed);
  } catch {
    throw new Error("Frond.Sensitive value was wiped and can no longer be unsealed");
  }
};

/** Wipes a sealed value in place, so every later `unseal` of it throws; answers whether it did. */
export const wipe = <T>(sealed: Sensitive<T>): boolean => Redacted.wipeUnsafe(sealed);

/** Whether `value` is a sealed value. */
export const isSealed = (value: unknown): value is Sensitive<unknown> => Redacted.isRedacted(value);
