// A node's key names one instance of its class in a runtime: `runtime.handle(Orders, { shopId })`.
// Every node declares its key: `key: Key.singleton()` for one instance per runtime, or
// `key: Key.structure<{ readonly shopId: string }>()` for one instance per key. A key is plain data,
// compared by value: its canonical form orders its fields, drops a field whose value is
// `undefined`, keeps an array element that is, and reads `-0` as `0`, so two keys that hold the
// same data name the same instance however each object was spelled. A structure key may project
// itself, `Key.structure<Row>((key) => ({ id: key.id }))`, and then its identity is the canonical
// form of what the projection answers: two keys whose projections hold the same data name one
// instance, and the key that made it is the one its bodies read. Each instance keeps a frozen copy
// of the key it was first named with, so a later write to the caller's object cannot change what
// its acquire and its operations read as `ctx.key`.

/** The key a node's key type sits under; it holds no value at runtime. */
declare const keyTypeKey: unique symbol;

/** The key a key declaration's runtime half sits under. */
export const keyDeclarationKey: unique symbol = Symbol("frond/key-declaration");

/**
 * What a node's key declaration holds at runtime: whether each key names an instance of its own,
 * and the projection that decides which keys share one, when it declares one.
 */
export interface KeyDeclaration {
  readonly keyed: boolean;
  readonly project: ((key: unknown) => unknown) | undefined;
}

/** What `Key.singleton` and `Key.structure` answer: the key's type, and how it names instances. */
export interface KeyType<K> {
  readonly [keyTypeKey]?: (key: K) => K;
  readonly [keyDeclarationKey]: KeyDeclaration;
}

/**
 * What a key's projection may answer, as far as a type can tell: a primitive, `null`, an array, or
 * an object that is neither a function nor a promise. An object typed by an interface, as a key
 * often is, compiles; the runtime walks the answer and refuses what is not plain data, such as a
 * `Date` or `NaN`.
 */
export type Projected =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<unknown>
  | (object & { readonly then?: never; readonly call?: never });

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

/** Names no key in a hook's arguments, for a node without a key that takes params after it. */
const none: unique symbol = Symbol("Frond.Key.none");

const singletonDeclaration: KeyType<undefined> = {
  [keyDeclarationKey]: { keyed: false, project: undefined },
};

/**
 * Declares a node's key. `Key.singleton()` declares one instance per runtime, named with no key.
 * `Key.structure<{ readonly shopId: string }>()` declares one instance per key, and a type that
 * is not plain data asks for an argument no value can fill, so the call does not compile. Its
 * optional projection decides identity: `Key.structure<Row>((key) => ({ id: key.id }))` names one
 * instance for every key with the same `id`, and the first key that names it is the one its
 * bodies read as `ctx.key`. The projection is pure and synchronous and answers plain data; what
 * it answers otherwise is refused with a `TypeError` where the key is given. `Key.none` fills the
 * key's place in a hook's arguments for a node without a key that takes params after it:
 * `useNode(Settings, Frond.Key.none, params)`.
 */
export const Key = {
  singleton: (): KeyType<undefined> => singletonDeclaration,
  // A constraint `K extends PlainData<K>` would be circular, so the check sits in the parameters.
  structure: <K>(
    ...declared: [K] extends [PlainData<K>]
      ? [project?: (key: K) => Projected]
      : [keyIsNotPlainData: never]
  ): KeyType<K> => ({
    [keyDeclarationKey]: {
      keyed: true,
      project: declared[0] as ((key: unknown) => unknown) | undefined,
    },
  }),
  none,
} as const;

/** Plain data in its canonical form: the text that compares it, and the frozen copy kept of it. */
export interface Canonical {
  readonly text: string;
  readonly value: unknown;
}

/**
 * What plain data in its canonical form belongs to: a node key, what a key's projection answers,
 * a node's params, or an operation's input.
 */
export type PlainKind = "key" | "identity" | "params" | "input";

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
  identity: { holds: "a key's projection answers", root: "identity" },
};

/**
 * The canonical form of no value: the params of a node that declares none, or the input of a call
 * made without one.
 */
export const noValue: Canonical = { text: "", value: undefined };

const identifier = /^[A-Za-z_$][\w$]*$/;

/**
 * One walk over plain data: what a refusal says it holds, the path its value sits at, the fields
 * and indexes from there to the value walked now, the objects that value sits in, and whether the
 * walk makes a frozen copy as well as the text.
 */
interface Walk {
  readonly holds: string;
  readonly root: string;
  readonly trail: Array<string | number>;
  readonly ancestors: Array<object>;
  readonly copies: boolean;
}

// Builds the path only for a refusal, so a walk that accepts its value writes no path at all.
const refuse = (walk: Walk, what: string): never => {
  let path = walk.root;
  for (const step of walk.trail) {
    path =
      typeof step === "number"
        ? `${path}[${step}]`
        : identifier.test(step)
          ? `${path}.${step}`
          : `${path}[${JSON.stringify(step)}]`;
  }
  throw new TypeError(`frond: ${walk.holds} only plain data, but ${path} is ${what}`);
};

const kindOf = (value: object): string => {
  const prototype: unknown = Object.getPrototypeOf(value);
  const name =
    typeof prototype === "object" && prototype !== null && "constructor" in prototype
      ? (prototype.constructor as { readonly name?: unknown }).name
      : undefined;
  return typeof name === "string" && name !== "" ? `a ${name}` : "an object with a prototype";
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
  walk.ancestors.push(value);
  const fields = value as Readonly<Record<string, unknown>>;
  let text = "{";
  const copied: Record<string, unknown> = {};
  for (const field of Object.keys(fields).sort()) {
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
  return walkOf({ holds, root, trail: [], ancestors: [], copies }, value);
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

/**
 * The canonical form of a key under its declaration: the text that names its instance and the
 * frozen copy the instance keeps. The text is the key text without a projection; with one, it is
 * the text of what the projection answers when handed the frozen copy, so every spelling of a key
 * is projected from one object, its fields in the same order. The whole key is walked either way,
 * so a key that is not plain data is refused even where its projection leaves the field out.
 * Throws a `TypeError` naming where the key, or what its projection answers, holds what is not
 * plain data.
 */
export const identityOf = (declaration: KeyDeclaration, key: unknown): Canonical => {
  const canonical = canonicalOf("key", key);
  return declaration.project === undefined
    ? canonical
    : {
        text: plainText("identity", declaration.project(canonical.value)),
        value: canonical.value,
      };
};

/**
 * The identity text of a key under its declaration: its key text without a projection, which
 * walks the key once and copies nothing, or else the text `identityOf` answers.
 */
export const identityText = (declaration: KeyDeclaration, key: unknown): string =>
  declaration.project === undefined ? keyText(key) : identityOf(declaration, key).text;
