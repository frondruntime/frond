// The write log: each landed Sorus update of the runtime's realm, with the sources it changed named
// by where they stand in the app. Sorus reports a box itself, not a place, so after each update
// this looks through the values the ready instances hold, and the shape the app declared at
// attach, for what the update changed. It looks each time rather than keep the places, since a
// write moves a box as easily as it changes one.
//
// A computed value is not looked into, so that looking runs none of the app's code.
//
// A source found nowhere is listed only when the app named it. The runtime keeps boxes of its own,
// such as each instance's state, and nothing tells them from an app's unnamed box; what they hold
// already crosses as events. An update with nothing left to list is not sent.
//
// It runs in the app after each update, so it is off unless the app turns it on.
import { Frond } from "@frondruntime/core";
import { type CollectionChange, Realm, Source, type UpdateRecord } from "@frondruntime/sorus";
import {
  defaultDepthLimit,
  type Encoded,
  type EncodeOptions,
  isObservable,
  kindOf,
  memberPath,
  namedRows,
  rowsOf,
} from "./encoder";
import { encodeAt } from "./policy";
import type { Place, ValuePolicy, WriteLine, WrittenSource } from "./protocol";

/** What a write log is made with. */
export interface WriteLogOptions {
  readonly runtime: Frond.Runtime;
  readonly realm: Realm;
  readonly shape: object | undefined;
  readonly values: ValuePolicy;
  readonly encoding: EncodeOptions;
}

/** A write log's two inputs: Sorus's updates, and the news that a node's value landed. */
export interface WriteLog {
  /** Writes one update out, or answers `undefined` for one with nothing to list. */
  readonly lineOf: (record: UpdateRecord) => WriteLine | undefined;
  /**
   * Has what stands in that instance's value looked for again, if it was found nowhere, before
   * the next update is written out.
   */
  readonly landed: (node: string, keyText: string) => void;
}

/** A value written out longer than this many characters is left out, for its length. */
const longestValue = 10_000;

const limited = (encoded: Encoded): Encoded => {
  const characters = JSON.stringify(encoded).length;
  return characters > longestValue ? { _tag: "EncodedTooLong", characters } : encoded;
};

/** One thing to look into: what it is, its path, and how deep it stands. */
interface Step {
  readonly value: object;
  readonly path: string;
  readonly depth: number;
}

// What stands directly in `value`, each with its path; nothing for a computed value or an atom.
const membersOf = (
  value: object,
  path: string,
  realm: Realm
): ReadonlyArray<readonly [path: string, member: unknown]> => {
  if (isObservable(value)) {
    return kindOf(value) === "box" ? [[path, Realm.untracked(realm, (read) => read(value))]] : [];
  }
  const rows = rowsOf(value);
  if (rows !== undefined) {
    return namedRows(value, rows, realm).map(([name, row]) => [`${path}[${name}]`, row]);
  }
  if (value instanceof Map) {
    return Array.from(value).flatMap(([key, member], index) => [
      [memberPath(path, index), key] as const,
      [memberPath(path, index), member] as const,
    ]);
  }
  if (Array.isArray(value) || value instanceof Set) {
    return Array.from(value, (member, index) => [memberPath(path, index), member] as const);
  }
  return Object.keys(value).map((key) => [
    memberPath(path, key),
    (value as Readonly<Record<string, unknown>>)[key],
  ]);
};

// Hands `found` each of `wanted` that stands in `root`, once, at its shortest path.
const search = (
  root: unknown,
  wanted: Pick<ReadonlySet<object>, "has">,
  { realm, encoding }: WriteLogOptions,
  found: (source: object, path: string) => void
): void => {
  const depthLimit = encoding.depthLimit ?? defaultDepthLimit;
  // A model holds its realm, whose own state is Sorus's and no place of the app's.
  const seen = new Set<object>([realm]);
  const steps: Array<Step> = [];
  const add = (value: unknown, path: string, depth: number): void => {
    if (typeof value === "object" && value !== null && depth <= depthLimit && !seen.has(value)) {
      seen.add(value);
      steps.push({ value, path, depth });
    }
  };
  add(root, "", 0);
  // The list grows as it is walked, so what stands nearer the root is met first.
  for (const { value, path, depth } of steps) {
    if (Frond.Sensitive.isSealed(value)) {
      continue;
    }
    if (wanted.has(value)) {
      found(value, path);
    }
    try {
      for (const [at, member] of membersOf(value, path, realm)) {
        add(member, at, depth + 1);
      }
    } catch {
      // What cannot be read holds nothing that can be found.
    }
  }
};

/** Makes a write log; see the module comment. */
export const makeWriteLog = (options: WriteLogOptions): WriteLog => {
  const { runtime, shape, values, encoding } = options;
  // The sources found nowhere. An update of these alone has nothing looked for, until a node's
  // value lands with one in it, an update writes one into what it changed, or a look for another
  // source finds it: most are the runtime's own boxes, written at each step of a job, and looking
  // for those each time would cost a walk of the whole app.
  const missed = new WeakSet<object>();
  const lookAgain = (value: unknown): void =>
    search(value, missed, options, (source) => missed.delete(source));

  const placesOf = (changed: ReadonlyArray<object>): ReadonlyMap<object, ReadonlyArray<Place>> => {
    const wanted = new Set(changed);
    const places = new Map<object, Array<Place>>();
    if (changed.every((source) => missed.has(source))) {
      return places;
    }
    const keep = (source: object, place: Place): void => {
      const kept = places.get(source);
      if (kept === undefined) {
        places.set(source, [place]);
      } else {
        kept.push(place);
      }
    };
    for (const entry of runtime.inspect()) {
      if (entry.state === "Ready") {
        const { node, keyText, incarnation } = entry;
        search(entry.value, wanted, options, (source, path) =>
          keep(source, { node, keyText, incarnation, path })
        );
      }
    }
    search(shape, wanted, options, (source, path) => keep(source, { path }));
    for (const source of wanted) {
      if (places.has(source)) {
        missed.delete(source);
      } else {
        missed.add(source);
      }
    }
    return places;
  };

  const encodeValue = (value: unknown): Encoded => encodeAt(values, value, encoding);

  const rowsWritten = ({ rows }: CollectionChange): Encoded =>
    rows.map(
      ({ key, before, after }): Encoded => ({
        key: encodeValue(key),
        ...(before === undefined ? {} : { before: encodeValue(before) }),
        ...(after === undefined ? {} : { after: encodeValue(after) }),
      })
    );

  // The instances whose value landed since the last update, by node and key text. They are looked
  // into at the next update, with one inspection for all of them: an inspection reads every
  // instance, and an app that starts hundreds of instances would otherwise pay for one per landing.
  const landedSince = new Map<string, Set<string>>();
  const lookIntoLanded = (): void => {
    if (landedSince.size === 0) {
      return;
    }
    for (const entry of runtime.inspect()) {
      if (entry.state === "Ready" && landedSince.get(entry.node)?.has(entry.keyText) === true) {
        lookAgain(entry.value);
      }
    }
    landedSince.clear();
  };

  return {
    landed: (node, keyText) => {
      const keys = landedSince.get(node);
      if (keys === undefined) {
        landedSince.set(node, new Set([keyText]));
      } else {
        keys.add(keyText);
      }
    },
    lineOf: (record) => {
      lookIntoLanded();
      lookAgain(record.boxes.map(({ after }) => after));
      lookAgain(record.collections.flatMap(({ rows }) => rows.map(({ after }) => after)));
      const placed = placesOf([
        ...record.boxes.map(({ box }) => box),
        ...record.collections.map(({ collection }) => collection),
        ...record.atoms,
      ]);
      const listed = (source: object, name: string | undefined): ReadonlyArray<WrittenSource> => {
        const places = placed.get(source) ?? [];
        if (name !== undefined) {
          return [{ places, name }];
        }
        return places.length === 0 ? [] : [{ places }];
      };
      const boxes = record.boxes.flatMap(({ box, before, after }) =>
        listed(box, Source.inspect(box).name).map((source) => ({
          ...source,
          before: limited(encodeValue(before)),
          after: limited(encodeValue(after)),
        }))
      );
      const collections = record.collections.flatMap((change) =>
        listed(change.collection, (change.collection as { readonly name?: string }).name).map(
          (source) => ({
            ...source,
            rows: limited(rowsWritten(change)),
            reordered: change.keys !== undefined,
          })
        )
      );
      const atoms = record.atoms.flatMap((atom) => listed(atom, undefined));
      if (boxes.length + collections.length + atoms.length === 0) {
        return undefined;
      }
      return {
        at: Date.now(),
        ...(record.name === undefined ? {} : { name: record.name }),
        stages: record.stages.map((stage) => stage ?? null),
        boxes,
        collections,
        atoms,
      };
    },
  };
};

/**
 * Hands `listener` each update of the realm that lists anything, until the answered function
 * stops it. A realm that takes no listener, as a disposed one, sends none.
 */
export const observeWrites = (
  log: WriteLog,
  realm: Realm,
  listener: (write: WriteLine) => void
): (() => void) => {
  try {
    return Realm.onUpdate(realm, (record) => {
      try {
        const line = log.lineOf(record);
        if (line !== undefined) {
          listener(line);
        }
      } catch {
        // A record that cannot be written out is left out, so the realm's `onError` never hears
        // of devtools.
      }
    });
  } catch {
    return () => undefined;
  }
};
