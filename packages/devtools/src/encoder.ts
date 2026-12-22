// Turns any value into JSON-safe data for the wire, and never throws, whatever a getter or a proxy
// does: each value it cannot read becomes `{ _tag: "EncodedUnreadable" }` in its own place, and
// the rest is encoded as it is.
//
// Values cross bare, by design: devtools shows the app's data as the app holds it. A
// `Frond.Sensitive` is the one exception, written `"<redacted>"` without ever being unsealed, so
// the sealed value is never read. A Sorus box or computed value crosses as its current value, read
// untracked in the realm the caller hands over, and a Sorus collection as its rows; with no realm,
// a box crosses as `{ _tag: "EncodedBox" }`.
//
// What JSON cannot hold crosses as a small tagged marker: a bigint, a symbol, a function, a number
// that is not finite, a `Date`, a `Map`, a `Set` and an `Error`. `undefined` is left out of an
// object and written `null` in an array, as `JSON.stringify` does. A value the walk meets again on
// its own path is a cycle, and an object nested past the depth limit is not walked. An object's own
// enumerable string keys are walked; a class's accessors and methods, on its prototype, are not.
import { Frond } from "@frondruntime/core";
import { type Computed, Realm, Source } from "@frondruntime/sorus";
import { Equal } from "effect";

/** JSON-safe data, as `encode` answers it. */
export type Encoded =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<Encoded>
  | { readonly [key: string]: Encoded };

/** What `encode` takes beside the value. */
export interface EncodeOptions {
  /**
   * How deep objects are walked: the value itself is at depth 0, and an object deeper than this
   * becomes `{ _tag: "EncodedDepthLimit" }`. The default is 32.
   */
  readonly depthLimit?: number;
  /** The realm a Sorus box is read in; without it a box becomes `{ _tag: "EncodedBox" }`. */
  readonly realm?: Realm;
}

/** How deep `encode` walks when it is not told. */
export const defaultDepthLimit = 32;

const redacted = "<redacted>";
const unreadable: Encoded = { _tag: "EncodedUnreadable" };
const cycle: Encoded = { _tag: "EncodedCycle" };
const depthLimited: Encoded = { _tag: "EncodedDepthLimit" };
const unreadBox: Encoded = { _tag: "EncodedBox" };

// Whether Sorus made `value`: a box, a computed value or an atom. Every one of them implements
// Effect's `Equal`, so only such an object pays for Sorus's `inspect`, which throws for any other.
const isObservable = (value: unknown): value is Computed<unknown> => {
  // Sorus's `inspect` checks what it is handed and throws for anything it did not make.
  const candidate = value as Computed<unknown>;
  if (!Equal.isEqual(candidate)) {
    return false;
  }
  try {
    Source.inspect(candidate);
    return true;
  } catch {
    return false;
  }
};

// The computed rows of a Sorus collection, which has no exported test of its own: an `Equal` object
// whose `rows` is an observable and whose `row` is a function.
const rowsOf = (value: object): Computed<unknown> | undefined => {
  if (!Equal.isEqual(value)) {
    return undefined;
  }
  const { rows, row } = value as { readonly rows?: unknown; readonly row?: unknown };
  return typeof row === "function" && isObservable(rows) ? rows : undefined;
};

const nameOf = (callable: unknown): string => {
  try {
    const name: unknown = (callable as { readonly name?: unknown }).name;
    return typeof name === "string" ? name : "";
  } catch {
    return "";
  }
};

/** Encodes `value` as JSON-safe data; see the module comment. Never throws. */
export const encode = (value: unknown, options: EncodeOptions = {}): Encoded => {
  const { realm, depthLimit = defaultDepthLimit } = options;
  // The objects on the path from the value to the one being walked: meeting one again is a cycle.
  const path = new Set<object>();

  // Encodes what `read` answers; a read that throws is unreadable.
  const field = (read: () => unknown, depth: number): Encoded | undefined => {
    let answered: unknown;
    try {
      answered = read();
    } catch {
      return unreadable;
    }
    return walk(answered, depth);
  };

  // Answers `undefined` for a value JSON leaves out: `undefined`, or an atom's read.
  const walk = (current: unknown, depth: number): Encoded | undefined => {
    switch (typeof current) {
      case "undefined":
        return undefined;
      case "string":
      case "boolean":
        return current;
      case "number":
        if (!Number.isFinite(current)) {
          return { _tag: "EncodedNumber", value: String(current) };
        }
        // JSON writes -0 as 0.
        return current === 0 ? 0 : current;
      case "bigint":
        return { _tag: "EncodedBigInt", value: current.toString() };
      case "symbol":
        return { _tag: "EncodedSymbol", value: current.toString() };
      case "function":
        return { _tag: "EncodedFunction", name: nameOf(current) };
    }
    if (typeof current !== "object" || current === null) {
      return null;
    }
    try {
      return walkObject(current, depth);
    } catch {
      // A revoked proxy, or a trap or an iterator that throws, makes the whole object unreadable.
      return unreadable;
    }
  };

  const walkObject = (current: object, depth: number): Encoded | undefined => {
    if (Frond.Sensitive.isSealed(current)) {
      return redacted;
    }
    if (path.has(current)) {
      return cycle;
    }
    if (depth > depthLimit) {
      return depthLimited;
    }
    path.add(current);
    try {
      return walkInside(current, depth);
    } finally {
      path.delete(current);
    }
  };

  const walkInside = (current: object, depth: number): Encoded | undefined => {
    const observable = isObservable(current) ? current : rowsOf(current);
    if (observable !== undefined) {
      if (realm === undefined) {
        return unreadBox;
      }
      // The box stays on the path, so a value that holds its own box is a cycle.
      return field(() => Realm.untracked(realm, (read) => read(observable)), depth);
    }
    const inner = depth + 1;
    if (current instanceof Date) {
      const time = current.getTime();
      const value = Number.isNaN(time) ? "Invalid Date" : current.toISOString();
      return { _tag: "EncodedDate", value };
    }
    if (current instanceof Map) {
      const entries = Array.from(
        current,
        ([key, value]): Encoded => [walk(key, inner) ?? null, walk(value, inner) ?? null]
      );
      return { _tag: "EncodedMap", entries };
    }
    if (current instanceof Set) {
      const values = Array.from(current, (value): Encoded => walk(value, inner) ?? null);
      return { _tag: "EncodedSet", values };
    }
    if (current instanceof Error) {
      const name = field(() => current.name, inner);
      const message = field(() => current.message, inner);
      return {
        _tag: "EncodedError",
        name: typeof name === "string" ? name : "Error",
        message: typeof message === "string" ? message : "",
      };
    }
    if (Array.isArray(current)) {
      const items: Array<Encoded> = [];
      for (let index = 0; index < current.length; index += 1) {
        items.push(field(() => current[index], inner) ?? null);
      }
      return items;
    }
    const entries: Array<readonly [string, Encoded]> = [];
    // Frond keeps the refusing record off a replacement instance's own fields.
    if (
      current instanceof Frond.NodeBase &&
      !Object.prototype.hasOwnProperty.call(current, "dependencies")
    ) {
      entries.push(["dependencies", unreadable]);
    }
    for (const key of Object.keys(current)) {
      const encoded = field(() => (current as Readonly<Record<string, unknown>>)[key], inner);
      if (encoded !== undefined) {
        entries.push([key, encoded]);
      }
    }
    // `fromEntries` defines each key as its own, so a key named `__proto__` stays data.
    return Object.fromEntries(entries);
  };

  try {
    return walk(value, 0) ?? null;
  } catch {
    return unreadable;
  }
};
