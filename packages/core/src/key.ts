// A node's key names one instance of its class in a runtime: `runtime.handle(Orders, { shopId })`.
// Every node declares its key: `key: Key.singleton()` for one instance per runtime, or
// `key: Key.structure<{ readonly shopId: string }>()` for one instance per key. A key is plain data,
// compared by value: its canonical form orders its fields, drops a field whose value is
// `undefined`, keeps an array element that is, and reads `-0` as `0`, so two keys that hold the
// same data name the same instance however each object was spelled. Every field of a key names the
// instance: data a fetch needs that should not name an instance of its own is a param. Each
// instance keeps a frozen copy of its key, so a later write to the caller's object cannot change
// what its acquire and its operations read as `ctx.key`.

/** The key a node's key type sits under; it holds no value at runtime. */
declare const keyTypeKey: unique symbol;

/** The key a key declaration's runtime half sits under. */
export const keyDeclarationKey: unique symbol = Symbol("frond/key-declaration");

/** What a node's key declaration holds at runtime: whether each key names an instance of its own. */
export interface KeyDeclaration {
  readonly keyed: boolean;
}

/** What `Key.singleton` and `Key.structure` answer: the key's type, and how it names instances. */
export interface KeyType<K> {
  readonly [keyTypeKey]?: (key: K) => K;
  readonly [keyDeclarationKey]: KeyDeclaration;
}

/**
 * A type made only of plain data, as a key and params are: strings, finite numbers, booleans,
 * `null`, and arrays and plain objects of them. A field may be absent or `undefined`, and an array
 * element may be `undefined`. A function, a `bigint`, a symbol, a field keyed by a symbol, or an
 * object with methods, such as a `Date` or a `Map`, reads as `never`, as do `any`, `object` and
 * `{}`, which may hold any of those. Types compare by shape, so an instance of a class whose
 * fields are all plain data compiles here, and the runtime refuses it where it is given.
 */
export type PlainData<V> = 0 extends 1 & V
  ? never
  : V extends string | number | boolean | null
    ? V
    : V extends bigint | symbol | undefined | ((...args: never) => unknown)
      ? never
      : V extends ReadonlyArray<unknown>
        ? { readonly [Field in keyof V]: PlainField<V[Field]> }
        : V extends object
          ? [keyof V] extends [never]
            ? never
            : // An array's iterator is a symbol-keyed member, so only an object is checked here.
              [Extract<keyof V, symbol>] extends [never]
              ? { readonly [Field in keyof V]: PlainField<V[Field]> }
              : never
          : never;

/**
 * Params in the shape the runtime takes them: a plain object at the top. A primitive, `null`, or
 * an array reads as `never`.
 */
export type PlainObject<P> =
  P extends ReadonlyArray<unknown> ? never : P extends object ? P : never;

/** A field of a plain object or an element of an array, either of which may be `undefined`. */
type PlainField<V> = 0 extends 1 & V ? never : V extends undefined ? V : PlainData<V>;

/** The key arguments a node of key type `K` takes after its class: none when it has no key. */
export type KeyArguments<K> = [K] extends [undefined] ? [] : [key: K];

/** The key a field that is no part of a node's key sits under; it holds no value at runtime. */
declare const notAFieldOfTheKey: unique symbol;

/** What a given key's field reads as when the node's key type declares no such field. */
export interface NotAFieldOfTheKey {
  readonly [notAFieldOfTheKey]: never;
}

/**
 * A given key as its key type allows it: every field the key type declares, and no other. A field
 * the key type does not declare reads as `never`, so a wider object, which TypeScript accepts
 * anywhere but in an object literal, is refused where the key is given. A tuple is checked
 * position by position, and a field or an element is checked as the whole key is, a union member
 * by member, since a wide member also fits an exact member's type.
 */
export type ExactKey<K, G> =
  G extends ReadonlyArray<unknown>
    ? K extends ReadonlyArray<infer KeyElement>
      ? number extends G["length"]
        ? ReadonlyArray<ExactPart<KeyElement, G[number]>>
        : {
            readonly [Index in keyof G]: Index extends keyof K
              ? ExactPart<K[Index], G[Index]>
              : ExactPart<KeyElement, G[Index]>;
          }
      : never
    : G extends object
      ? K extends unknown
        ? G extends K
          ? {
              readonly [Field in keyof G]: Field extends keyof K
                ? ExactPart<K[Field], G[Field]>
                : NotAFieldOfTheKey;
            }
          : never
        : never
      : G extends K
        ? G
        : K;

/** A field or an element of a given key, exact as a whole key is: every union member exact. */
type ExactPart<K, G> = ExactKey<K, G> & EveryMemberExact<K, G>;

/**
 * The key arguments a node of key type `K` takes, given as `G`: none, or the key with no field
 * beyond `K`'s.
 */
export type ExactKeyArguments<K, G> = [K] extends [undefined] ? [] : [key: ExactGivenKey<K, G>];

/** A key given as `G` for a node of key type `K`, refused when any of its members is wider. */
export type ExactGivenKey<K, G> = G & ExactPart<K, G>;

/**
 * The members of a given key that hold a field the key type does not declare. A union is checked
 * member by member, since a wide member also fits an exact member's type.
 */
type WideMembers<K, G> = G extends unknown ? (G extends ExactKey<K, G> ? never : G) : never;

/** Nothing when every member of a given key is exact; else what its wide members must be. */
type EveryMemberExact<K, G> = [WideMembers<K, G>] extends [never]
  ? unknown
  : ExactKey<K, WideMembers<K, G>>;

/** Names no key in a hook's arguments, for a node without a key that takes params after it. */
const none: unique symbol = Symbol("Frond.Key.none");

const singletonDeclaration: KeyType<undefined> = {
  [keyDeclarationKey]: { keyed: false },
};

// It holds no key type at runtime, so one object serves every structure key's declaration.
const structureDeclaration: Pick<KeyType<unknown>, typeof keyDeclarationKey> = {
  [keyDeclarationKey]: { keyed: true },
};

/**
 * Declares a node's key. `Key.singleton()` declares one instance per runtime, named with no key.
 * `Key.structure<{ readonly shopId: string }>()` declares one instance per key, every field of it
 * naming the instance. A type that is not plain data, or `never`, which no key could fill, asks for
 * an argument no value can fill, so the call does not compile. `Key.none` fills the key's place in
 * a hook's arguments for a node without a key that takes params after it:
 * `useNode(Settings, Frond.Key.none, params)`.
 */
export const Key = {
  singleton: (): KeyType<undefined> => singletonDeclaration,
  // A constraint `K extends PlainData<K>` would be circular, so the check sits in the parameters.
  structure: <K>(
    ..._declared: [K] extends [never]
      ? [keyIsNever: never]
      : [K] extends [PlainData<K>]
        ? []
        : [keyIsNotPlainData: never]
  ): KeyType<K> => structureDeclaration as KeyType<K>,
  none,
} as const;

/** Plain data in its canonical form: the text that compares it, and the frozen copy kept of it. */
export interface Canonical {
  readonly text: string;
  readonly value: unknown;
}

/** What plain data in its canonical form belongs to: a node key, a node's params, or an operation's input. */
export type PlainKind = "key" | "params" | "input";

/**
 * Each kind's refusal: what it says the value holds, the path the value sits at, and, for a kind
 * that is a plain object at its top, what it says the value is.
 */
const plainKinds: {
  readonly [Kind in PlainKind]: {
    readonly holds: string;
    readonly root: string;
    readonly object?: string;
  };
} = {
  key: { holds: "a node key holds", root: "key" },
  params: { holds: "node params hold", root: "params", object: "node params are a plain object" },
  input: { holds: "an operation input holds", root: "input" },
};

/**
 * The canonical form of no value: the params of a node that declares none, or the input of a call
 * made without one.
 */
export const noValue: Canonical = { text: "", value: undefined };

const identifier = /^[A-Za-z_$][\w$]*$/;

/** How deep a node key may nest arrays and objects: real keys nest a level or two. */
export const keyDepthLimit = 32;

/** How long a node key's text may be, as 0.x capped it: the text rides on every event. */
export const keyTextLimit = 2048;

/**
 * One walk over plain data: what a refusal says it holds, the path its value sits at, the fields
 * and indexes from there to the value walked now, the objects that value sits in, and whether the
 * walk makes a frozen copy as well as the text.
 */
interface Walk {
  readonly holds: string;
  readonly root: string;
  /** How many arrays and objects deep the walk may go; none for params and input. */
  readonly depth: number | undefined;
  readonly trail: Array<string | number>;
  readonly ancestors: Array<object>;
  readonly copies: boolean;
}

// Builds the path only for a refusal, so a walk that accepts its value writes no path at all.
const pathOf = (walk: Walk): string => {
  let path = walk.root;
  for (const step of walk.trail) {
    path =
      typeof step === "number"
        ? `${path}[${step}]`
        : identifier.test(step)
          ? `${path}.${step}`
          : `${path}[${JSON.stringify(step)}]`;
  }
  return path;
};

const refuse = (walk: Walk, what: string): never => {
  throw new TypeError(`frond: ${walk.holds} only plain data, but ${pathOf(walk)} is ${what}`);
};

// Names what a value that is not a plain object or array is: an instance of its class, an array or
// an object from another realm, or an object that inherits from another.
const kindOf = (value: object): string => {
  if (Array.isArray(value)) {
    return "an array from another realm or with another prototype";
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  const name =
    typeof prototype === "object" && prototype !== null && "constructor" in prototype
      ? (prototype.constructor as { readonly name?: unknown }).name
      : undefined;
  if (name === "Object") {
    return Object.getPrototypeOf(prototype) === null
      ? "an object from another realm"
      : "an object that inherits from another object";
  }
  return typeof name === "string" && name !== ""
    ? `${/^[AEIO]/.test(name) ? "an" : "a"} ${name}`
    : "an object that inherits from another object";
};

const undefinedElement: Canonical = { text: "undefined", value: undefined };

// Walks one value of plain data, refusing what is not plain data, and writes its text and, when
// the walk copies, its frozen copy from the same read of each field and index, so the two hold the
// same data even where a getter answers differently each time it is read. Fields are written in
// sorted order and a field set to `undefined` is left out, so two values that hold the same data
// share one text however each was spelled. An array element that is `undefined` is kept, since
// leaving it out would move the elements after it, and is written as `undefined`, which JSON never
// writes, so it reads apart from `null`; a hole is refused, as is an array with a field beyond its
// elements. `-0` is read as `0`, and every array and object of the copy is frozen. A value that
// contains itself is refused rather than walked without end.
const walkOf = (walk: Walk, value: unknown): Canonical => {
  switch (typeof value) {
    case "string":
      return { text: JSON.stringify(value), value };
    case "boolean":
      return { text: value ? "true" : "false", value };
    case "number":
      // `JSON.stringify` writes `-0` as `0`.
      return Number.isFinite(value)
        ? { text: JSON.stringify(value), value: Object.is(value, -0) ? 0 : value }
        : refuse(walk, String(value));
    case "undefined":
      return refuse(walk, "undefined");
    case "bigint":
    case "symbol":
    case "function":
      return refuse(walk, `a ${typeof value}`);
    case "object":
      break;
  }
  if (value === null) {
    return { text: "null", value: null };
  }
  if (walk.ancestors.includes(value)) {
    return refuse(walk, "the object it sits in");
  }
  if (walk.depth !== undefined && walk.ancestors.length >= walk.depth) {
    throw new TypeError(
      `frond: ${walk.holds} at most ${walk.depth} levels of arrays and objects, but ` +
        `${pathOf(walk)} is deeper`
    );
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (Array.isArray(value) && prototype === Array.prototype) {
    walk.ancestors.push(value);
    let text = "[";
    const copied: Array<unknown> = [];
    // Read by index rather than with `map`, which skips a hole, or an array's own iterator, which
    // could answer other data.
    for (let index = 0; index < value.length; index += 1) {
      walk.trail.push(index);
      const read: unknown = index in value ? value[index] : refuse(walk, "a hole");
      const item = read === undefined ? undefinedElement : walkOf(walk, read);
      text += `${index === 0 ? "" : ","}${item.text}`;
      if (walk.copies) {
        copied.push(item.value);
      }
      walk.trail.pop();
    }
    // Every index is present by now, so an own name beyond them and `length`, or a symbol field,
    // is a field the copy by index would drop: a regex match's `index`, a template's `raw`.
    if (
      Object.getOwnPropertyNames(value).length !== value.length + 1 ||
      Object.getOwnPropertySymbols(value).length > 0
    ) {
      return refuse(walk, "an array with a field beyond its elements");
    }
    walk.ancestors.pop();
    return { text: `${text}]`, value: walk.copies ? Object.freeze(copied) : undefined };
  }
  if (prototype !== Object.prototype && prototype !== null) {
    return refuse(walk, kindOf(value));
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return refuse(walk, "an object with a symbol field");
  }
  const fields = value as Readonly<Record<string, unknown>>;
  const names = Object.keys(fields);
  // A field that is not enumerable would be in neither the text nor the copy.
  if (Object.getOwnPropertyNames(value).length !== names.length) {
    return refuse(walk, "an object with a field that is not enumerable");
  }
  walk.ancestors.push(value);
  let text = "{";
  const copied: Record<string, unknown> = {};
  for (const field of names.sort()) {
    const read = fields[field];
    if (read !== undefined) {
      walk.trail.push(field);
      const item = walkOf(walk, read);
      text += `${text === "{" ? "" : ","}${JSON.stringify(field)}:${item.text}`;
      if (walk.copies) {
        // Defined rather than assigned, so a field named `__proto__` stays a field.
        Object.defineProperty(copied, field, { value: item.value, enumerable: true });
      }
      walk.trail.pop();
    }
  }
  walk.ancestors.pop();
  return { text: `${text}}`, value: walk.copies ? Object.freeze(copied) : undefined };
};

const describe = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "an array" : `a ${typeof value}`;

// Walks a value of one kind from its root, refusing a kind that is a plain object at its top
// when the value is not one.
const walkKind = (kind: PlainKind, value: unknown, copies: boolean): Canonical => {
  const { holds, root, object } = plainKinds[kind];
  if (
    object !== undefined &&
    (typeof value !== "object" || value === null || Array.isArray(value))
  ) {
    throw new TypeError(`frond: ${object}, but ${root} is ${describe(value)}`);
  }
  const walked = walkOf(
    {
      holds,
      root,
      depth: kind === "key" ? keyDepthLimit : undefined,
      trail: [],
      ancestors: [],
      copies,
    },
    value
  );
  if (kind === "key" && walked.text.length > keyTextLimit) {
    throw new TypeError(
      `frond: a node key's text is at most ${keyTextLimit} characters, but key's is ` +
        `${walked.text.length}`
    );
  }
  return walked;
};

/**
 * The text of plain data of one kind: the text two values that hold the same data share. Throws a
 * `TypeError` naming where the value holds something that is not plain data.
 */
export const plainText = (kind: PlainKind, value: unknown): string =>
  walkKind(kind, value, false).text;

/**
 * The canonical form of plain data of one kind: its text and its frozen copy, both from one read
 * of the value. Throws a `TypeError` naming where the value holds something that is not plain
 * data.
 */
export const canonicalOf = (kind: PlainKind, value: unknown): Canonical =>
  walkKind(kind, value, true);

/**
 * The key text of a node key: the text two keys that hold the same data share. Throws a
 * `TypeError` naming where the key holds something that is not plain data.
 */
export const keyText = (key: unknown): string => plainText("key", key);
