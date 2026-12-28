// Turns any value into JSON-safe data for the wire, and never throws, whatever a getter or a proxy
// does: each value it cannot read becomes `{ _tag: "EncodedUnreadable" }` in its own place, and
// the rest is encoded as it is.
//
// Values cross bare, by design: devtools shows the app's data as the app holds it. A
// `Frond.Sensitive` is the one exception, written `"<redacted>"` without ever being unsealed, so
// the sealed value is never read. A Sorus box or computed value crosses as its current value, read
// untracked in the realm the caller hands over, and a Sorus collection as its rows; with no realm,
// a box crosses as `{ _tag: "EncodedBox" }`. The realm itself, which every Sorus model holds, crosses
// as `{ _tag: "EncodedRealm" }`: what is in it is Sorus's, not the app's.
//
// What JSON cannot hold crosses as a small tagged marker: a bigint, a symbol, a function, a number
// that is not finite, a `Date`, a `Map`, a `Set` and an `Error`. `undefined` is left out of an
// object and written `null` in an array, as `JSON.stringify` does. A value the walk meets again on
// its own path is a cycle, and an object nested past the depth limit is not walked. An object's own
// enumerable string keys are walked; a class's accessors and methods, on its prototype, are not.
//
// `encodeSources` follows the same walk and writes each Sorus source as its value beside what Sorus
// knows of it and its path from the value, such as `$messages` or `rows[a1].$done`: a collection's
// row is named by its key, which stays its own when the order changes. Beside each source's
// dependencies it writes `dependencyPaths`, in the same order: the path in the value of each source
// it read, by Sorus's id rather than its name, which may be shared or missing; `null` for one the
// value does not hold, such as a package's private box. A source the value holds twice is named by
// the first path the walk meets.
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
const realmHeld: Encoded = { _tag: "EncodedRealm" };

/**
 * Whether Sorus made `value`: a box, a computed value or an atom. Every one of them implements
 * Effect's `Equal`, so only such an object pays for Sorus's `inspect`, which throws for any other.
 */
export const isObservable = (value: unknown): value is Computed<unknown> => {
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

/**
 * The computed rows of a Sorus collection, which has no exported test of its own: an `Equal` object
 * whose `rows` is an observable and whose `row` is a function.
 */
export const rowsOf = (value: object): Computed<unknown> | undefined => {
  if (!Equal.isEqual(value)) {
    return undefined;
  }
  const { rows, row } = value as { readonly rows?: unknown; readonly row?: unknown };
  return typeof row === "function" && isObservable(rows) ? rows : undefined;
};

/**
 * Which kind of source `source` is. Sorus exports no test of it, so this reads the one method each
 * kind alone has.
 */
export const kindOf = (source: object): "atom" | "box" | "computed" => {
  if ("write" in source) {
    return "box";
  }
  return "mark" in source ? "atom" : "computed";
};

/** The path of the member `key`, or of the item at an index, of what stands at `at`. */
export const memberPath = (at: string, key: string | number): string => {
  if (typeof key === "number") {
    return `${at}[${key}]`;
  }
  return at === "" ? key : `${at}.${key}`;
};

/** A collection's rows now, each with the name its key gives it in a path. */
export const namedRows = (
  collection: object,
  rows: Computed<unknown>,
  realm: Realm
): ReadonlyArray<readonly [name: string, row: unknown]> => {
  const { keys } = collection as { readonly keys?: unknown };
  const [items, names] = Realm.untracked(realm, (read) => [
    read(rows) as ReadonlyArray<unknown>,
    isObservable(keys) ? (read(keys) as ReadonlyArray<unknown>) : [],
  ]);
  return items.map((item, index) => [String(index < names.length ? names[index] : index), item]);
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
export const encode = (value: unknown, options: EncodeOptions = {}): Encoded =>
  encodeWalk(value, options, false);

/** Encodes `value` as `encode` does, each Sorus source in it as an `EncodedSource`. */
export const encodeSources = (value: unknown, options: EncodeOptions = {}): Encoded =>
  encodeWalk(value, options, true);

const encodeWalk = (value: unknown, options: EncodeOptions, sources: boolean): Encoded => {
  const { realm, depthLimit = defaultDepthLimit } = options;
  // The objects on the path from the value to the one being walked: meeting one again is a cycle.
  const path = new Set<object>();

  // Only a source's own encoding shows a path, so without one none is written.
  // Each source's first path, by Sorus's id, and what each source read, to be matched after the
  // walk, since a computed value may stand before what it reads.
  const pathsById = new Map<number, string>();
  const readers: Array<readonly [ids: ReadonlyArray<number>, paths: Array<string | null>]> = [];
  const member = (at: string, key: string | number): string => (sources ? memberPath(at, key) : "");

  // Encodes what `read` answers; a read that throws is unreadable.
  const field = (read: () => unknown, depth: number, at: string): Encoded | undefined => {
    let answered: unknown;
    try {
      answered = read();
    } catch {
      return unreadable;
    }
    return walk(answered, depth, at);
  };

  // Answers `undefined` for a value JSON leaves out: `undefined`, or an atom's read.
  const walk = (current: unknown, depth: number, at: string): Encoded | undefined => {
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
      return walkObject(current, depth, at);
    } catch {
      // A revoked proxy, or a trap or an iterator that throws, makes the whole object unreadable.
      return unreadable;
    }
  };

  const walkObject = (current: object, depth: number, at: string): Encoded | undefined => {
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
      return walkInside(current, depth, at);
    } finally {
      path.delete(current);
    }
  };

  // A source with its value and what Sorus knows of it. Inspected after its value was read, so a
  // computed value nobody read before lists what it depends on.
  const sourceOf = (
    current: object,
    observable: Computed<unknown>,
    read: Encoded | undefined,
    at: string
  ): Encoded => {
    const { id, name, observers, dependencies, dependencyIds, lastReason, stages } =
      Source.inspect(observable);
    if (!pathsById.has(id)) {
      pathsById.set(id, at);
    }
    const dependencyPaths: Array<string | null> = [];
    readers.push([dependencyIds, dependencyPaths]);
    return {
      _tag: "EncodedSource",
      kind: current === observable ? kindOf(observable) : "collection",
      path: at,
      ...(name === undefined ? {} : { name }),
      ...(read === undefined ? {} : { value: read }),
      observers,
      dependencies,
      dependencyPaths,
      ...(lastReason === undefined ? {} : { lastReason }),
      stages,
    };
  };

  const rowsRead = (
    collection: object,
    rows: Computed<unknown>,
    from: Realm,
    depth: number,
    at: string
  ): Encoded =>
    namedRows(collection, rows, from).map(
      ([name, item]): Encoded => walk(item, depth + 1, `${at}[${name}]`) ?? null
    );

  const walkInside = (current: object, depth: number, at: string): Encoded | undefined => {
    if (current === realm) {
      return realmHeld;
    }
    const observable = isObservable(current) ? current : rowsOf(current);
    if (observable !== undefined) {
      if (realm === undefined) {
        return unreadBox;
      }
      // The box stays on the path, so a value that holds its own box is a cycle.
      const read =
        !sources || observable === current
          ? field(() => Realm.untracked(realm, (reader) => reader(observable)), depth, at)
          : rowsRead(current, observable, realm, depth, at);
      return sources ? sourceOf(current, observable, read, at) : read;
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
        ([key, each], index): Encoded => [
          walk(key, inner, member(at, index)) ?? null,
          walk(each, inner, member(at, index)) ?? null,
        ]
      );
      return { _tag: "EncodedMap", entries };
    }
    if (current instanceof Set) {
      const values = Array.from(
        current,
        (each, index): Encoded => walk(each, inner, member(at, index)) ?? null
      );
      return { _tag: "EncodedSet", values };
    }
    if (current instanceof Error) {
      const name = field(() => current.name, inner, at);
      const message = field(() => current.message, inner, at);
      return {
        _tag: "EncodedError",
        name: typeof name === "string" ? name : "Error",
        message: typeof message === "string" ? message : "",
      };
    }
    if (Array.isArray(current)) {
      const items: Array<Encoded> = [];
      for (let index = 0; index < current.length; index += 1) {
        items.push(field(() => current[index], inner, member(at, index)) ?? null);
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
      const encoded = field(
        () => (current as Readonly<Record<string, unknown>>)[key],
        inner,
        member(at, key)
      );
      if (encoded !== undefined) {
        entries.push([key, encoded]);
      }
    }
    // `fromEntries` defines each key as its own, so a key named `__proto__` stays data.
    return Object.fromEntries(entries);
  };

  try {
    const encoded = walk(value, 0, "") ?? null;
    for (const [ids, paths] of readers) {
      for (const id of ids) {
        paths.push(pathsById.get(id) ?? null);
      }
    }
    return encoded;
  } catch {
    return unreadable;
  }
};
