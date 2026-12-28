// A node is a class the node factory makes from two parts, what it is and what it does:
// `class Desk extends Frond.Node({ name, key, result }, { acquire }) {}`. The class carries its
// definition under a key only this package reads, so a node class is a token the runtime looks up,
// never an Effect key. The first part, the declaration, is types and data: the node's name, its
// key, the type of its value, `result: Frond.Result.type<R>()`, its dependencies and params, and
// its validity policy. The second, the behavior, is its Effect bodies, each with its body first and
// its options after: `acquire: Frond.Acquire(body, { timeout, failures })`, its operations, its
// refresh and its live body. TypeScript fixes every type the declaration names before it types the
// behavior, so each body's `ctx` is typed with no generic or annotation written; the two parts in
// one object would leave the bodies untyped. The acquire's body is a generator of Effects run with
// `Effect.gen` once per incarnation, and `Acquire` refuses at compile time every requirement that
// is not `Scope.Scope` or a `Context.Reference`: a reference has no identifier, so it adds nothing
// to the requirement channel. Its
// dependencies, when it declares some, are read before its acquire runs, and the acquire and every
// body see each as `ctx.dependencies.<name>`. Every node declares its key: `Key.singleton()` for one
// instance per runtime, or `Key.structure<K>()` for one instance per key text, and its
// dependencies, its acquire, and every body read the key the instance was named with.
// A node that declares params reads its first params from its key, and declares a refresh, the one
// way to change them; its acquire and every body read the params as `ctx.params`. Its live body,
// when it declares one, runs from `Ready` until its incarnation ends; `live.ts` says how.
import type { Realm, RealmService } from "@frondruntime/sorus-effect";
import { type Effect, Schema, type Scope } from "effect";
import type { Publish, Subscribe } from "./channel";
import type {
  DeclaredDependencies,
  Dependencies,
  DependencyFailureOf,
  DependencyViews,
  ErasedViews,
  NoDependencies,
} from "./dependency";
import type { Journal } from "./journal";
import {
  type KeyDeclaration,
  type KeyType,
  keyDeclarationKey,
  type PlainData,
  type PlainObject,
} from "./key";
import type { LiveChecked, LiveFor } from "./live";
import { NodeBase, type NodeConstructionFailed } from "./nodeBase";
import { keepMeta, type MetaField, type NodeMeta } from "./nodeMeta";
import {
  type Admission,
  type FailureYielded,
  generated,
  type InputSchema,
  type Operation,
  type OperationChecked,
  type OperationFor,
  type Shaped,
} from "./operation";
import type { DeclaredParams } from "./params";
import type { RefreshChecked, RefreshContext, RefreshFor } from "./refresh";
import type { ResultType } from "./result";
import type { Calls } from "./runtime/runtime";
import {
  bounded,
  type CloseLimit,
  closeLimitOf,
  type TimedOutOf,
  type Timeout,
  timeoutOf,
} from "./timeout";
import {
  type ErasedValidity,
  type ResultValidity,
  type ValidityPolicy,
  type ValidityRule,
  validityRuleOf,
} from "./validity";

/**
 * What an acquire body is handed: the instance's key, the views of the node's dependencies, the
 * params it fetches with, the runtime's realm, and its channels.
 */
export interface NodeContext<Deps = NoDependencies, K = undefined, P = undefined> {
  /** The key the instance was named with, as a frozen copy; `undefined` for a node without one. */
  readonly key: K;
  readonly dependencies: DependencyViews<Deps>;
  /** The node's params as the acquire starts, a frozen copy; `undefined` for a node without them. */
  readonly params: P;
  /** The runtime's realm, which the result's boxes are made in. */
  readonly realm: Realm;
  /** Publishes a value on a channel of the runtime. */
  readonly publish: Publish;
  /** Subscribes to a channel of the runtime from this call until the incarnation's close begins. */
  readonly subscribe: Subscribe;
}

/** What the runtime hands an acquire or a body, whatever key and dependencies its node declared. */
export interface ErasedContext {
  readonly key: unknown;
  readonly dependencies: ErasedViews;
  readonly params: unknown;
  readonly realm: Realm;
  readonly publish: Publish;
}

/** What the runtime hands an acquire or a live body: a body's context, and a subscribe. */
export interface ErasedSubscribingContext extends ErasedContext {
  readonly subscribe: Subscribe;
}

/** What an acquire takes beside its body. */
export interface AcquireOptions<T = Timeout> {
  /**
   * How long the body may run once its dependencies are read: past it, the body is interrupted
   * and the acquire fails with `TimedOut`, which stands until a retry. Every acquire declares one;
   * `"unbounded"` declares none.
   */
  readonly timeout: T;
  /**
   * How long this node's close may run, in place of the runtime's `closeTimeout`: a duration, or
   * `"unbounded"` for no limit. The runtime's applies when absent.
   */
  readonly closeTimeout?: Timeout;
  /**
   * `"opaque"` replaces a defect that ends this body, before any report, span, log line, devtools
   * event or caller sees it, with one error naming the node and the body, such as
   * `Room.refresh crashed`, which carries no message, cause or stack from the original. The
   * defect is still filed, with its node, body and span. Typed failures are untouched.
   */
  readonly defects?: "opaque";
}

/**
 * A node's acquire, typed by the value it answers, how it fails, and the dependencies, key and
 * params of the node it sits in.
 */
export interface Acquire<A, Failure, Deps = NoDependencies, K = undefined, P = undefined> {
  // A call signature, so the node hands the body its context: TypeScript reads the dependencies,
  // key and params from the type the node's `acquire` field expects of what `Acquire` answers.
  (ctx: NodeContext<Deps, K, P>): Effect.Effect<A, Failure, Scope.Scope>;
  /** The node's own close limit; the runtime's applies when absent. */
  readonly closeTimeout: CloseLimit | undefined;
  /** Whether a defect of the body is replaced by one that names only the node and the body. */
  readonly opaque: boolean;
}

/**
 * Declares a node's acquire: `Frond.Acquire(body, { timeout })`, placed in a node's
 * `acquire` field, which types the body by the node's key, dependencies and params. Every Effect
 * the body yields requires nothing but `Scope.Scope` or a `Context.Reference`, which adds no
 * requirement.
 */
export const Acquire = <
  Yielded extends Effect.Effect<unknown, unknown, Scope.Scope>,
  A,
  T extends Timeout = Timeout,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Deps = NoDependencies,
  K = undefined,
  P = undefined,
>(
  body: (ctx: NodeContext<Deps, K, P>) => Generator<Yielded, A, never>,
  options: AcquireOptions<T>
): Acquire<A, FailureYielded<Yielded> | TimedOutOf<T>, Deps, K, P> => {
  // An options object left out reads as a timeout left out, which `timeoutOf` refuses.
  const timeout = timeoutOf(options?.timeout, "an acquire");
  const closeTimeout =
    options?.closeTimeout === undefined
      ? undefined
      : closeLimitOf(options.closeTimeout, "an acquire's close");
  // `bounded` adds `TimedOut` unless the timeout is `"unbounded"`, which `TimedOutOf` types.
  const run = (ctx: NodeContext<Deps, K, P>) =>
    bounded(
      generated(() => body(ctx)),
      timeout
    ) as Effect.Effect<A, FailureYielded<Yielded> | TimedOutOf<T>, Scope.Scope>;
  return Object.assign(run, { closeTimeout, opaque: options?.defects === "opaque" });
};

/** Whether a declared refresh or live body replaces its defects, as `defects: "opaque"` asks. */
const opaqueOf = (body: unknown): boolean =>
  (body as { readonly opaque?: boolean }).opaque === true;

/** The key a node class keeps its definition under. */
export const definitionKey: unique symbol = Symbol("frond/node-definition");

/**
 * A node class's declared name, the name its events, reports and inspection carry. Takes any
 * class `Frond.Node` made, whatever its types.
 */
export const nodeName = (node: { readonly [definitionKey]: { readonly name: string } }): string =>
  node[definitionKey].name;

/**
 * A node class's operations, by name in declaration order, each with its input's schema, or
 * `undefined` for one declared without. Takes any class `Frond.Node` made, whatever its types.
 */
export const operationInputs = (node: {
  readonly [definitionKey]: {
    readonly operations: ReadonlyMap<string, { readonly input?: InputSchema }>;
  };
}): ReadonlyMap<string, InputSchema | undefined> =>
  new Map([...node[definitionKey].operations].map(([name, { input }]) => [name, input]));

/**
 * The operations a node whose result is `A` and whose dependencies are seen as `Views` may
 * declare, keyed by the name a consumer calls.
 */
export type Operations<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = never,
> = Readonly<Record<string, OperationFor<A, Views, K, P, V>>>;

/** An operation as the runtime runs it, whatever input and output it was declared with. */
export interface OperationDefinition<A> {
  // A method, so a node class of any result stays a dependency of the erased node type.
  body(
    ctx: ErasedContext & {
      readonly result: A;
      readonly self: () => NodeBase<A>;
      readonly revision: number;
      readonly validity: Pick<ErasedValidity, "state">;
    },
    input: unknown
  ): Effect.Effect<unknown, unknown, Scope.Scope | Journal>;
  readonly admission: Admission;
  /** Whether a defect of the body is replaced by one that names only the node and the body. */
  readonly opaque: boolean;
  /** The input's schema, when the operation declares one. */
  readonly input?: InputSchema;
  /** Whether an input passes the schema's type side, checks included; absent without a schema. */
  readonly accepts?: (input: unknown) => boolean;
}

/** A refresh as the runtime runs it, whatever params and dependencies it was declared with. */
export interface RefreshDefinition<A> {
  // A method, so a node class of any result stays a dependency of the erased node type.
  body(
    ctx: ErasedContext & {
      readonly result: A;
      readonly update: RefreshContext<A>["update"];
      readonly validity: RefreshContext<A>["validity"];
    }
  ): Effect.Effect<void, unknown, Scope.Scope>;
  /** Whether a defect of the body is replaced by one that names only the node and the body. */
  readonly opaque: boolean;
}

/**
 * A live body as the runtime runs it, whatever params and dependencies it was declared with. Its
 * failure is erased: the node factory's bound keeps it `never`, and the runtime reports any cause
 * it ends in but an interrupt.
 */
export interface LiveDefinition<A> {
  // A method, so a node class of any result stays a dependency of the erased node type.
  body(
    ctx: ErasedSubscribingContext & {
      readonly result: A;
      readonly update: RefreshContext<A>["update"];
    }
  ): Effect.Effect<void, unknown, Scope.Scope | RealmService>;
  /** Whether a defect of the body is replaced by one that names only the node and the body. */
  readonly opaque: boolean;
}

/**
 * What the runtime reads from a node class: its name, whether it is keyed, its dependencies, its
 * acquire, its operations, its first params, its refresh, and its live body.
 */
export interface Definition<A, E> {
  readonly name: string;
  /** How the node's keys name its instances: one for all, or one per key text. */
  readonly key: KeyDeclaration;
  /** The node's declared dependencies, read from an instance's key; none when absent. */
  readonly dependencies?: (key: unknown) => Dependencies;
  /**
   * The `dependencies` record a replaced node holds for an original that declares some: reading or
   * listing it throws. Absent for every other class.
   */
  readonly withoutDependencies?: ErasedViews;
  readonly acquire: (ctx: ErasedSubscribingContext) => Effect.Effect<A, E, Scope.Scope>;
  /** How long the node's close may run; the runtime's close limit applies when absent. */
  readonly closeTimeout?: CloseLimit;
  /** Whether a defect of the acquire is replaced by one that names only the node and the body. */
  readonly opaqueAcquire: boolean;
  readonly operations: ReadonlyMap<string, OperationDefinition<A>>;
  /** The node's first params, read from an instance's key; absent without params. */
  readonly params?: (key: unknown) => unknown;
  /** The node's refresh; absent when it declares none. */
  readonly refresh?: RefreshDefinition<A>;
  /** The node's live body; absent when it declares none. */
  readonly live?: LiveDefinition<A>;
  /** How the node's value goes stale; `static` when it declares no policy. */
  readonly resultValidity: ValidityRule;
  /**
   * The class constructed for each incarnation in place of the one the runtime was handed: a
   * test fake's own; absent for every class `Frond.Node` made, which is constructed itself.
   */
  readonly constructs?: new () => object;
}

/**
 * A class the node factory made, typed by the value its acquire answers, how it fails, the
 * operations it declares, its key, its params, its refresh, and its validity policy; each of key,
 * params and refresh is `undefined` when it declares none.
 */
export interface NodeClass<
  A,
  E,
  Ops = NoOperations,
  K = undefined,
  P = undefined,
  R = undefined,
  V extends ValidityPolicy = ValidityPolicy,
  Views = unknown,
  Checked = BodiesAllowed,
> {
  /** Whether each body has the shape its kind needs: read where the class is first used. */
  readonly [checkedKey]?: Checked;
  /**
   * Constructed by the runtime once per incarnation, after its acquire answers; a `new` anywhere
   * else throws.
   */
  new (): NodeBase<A, Views, K, P, Calls<Ops, E>>;
  readonly [definitionKey]: Definition<A, E>;
  /** The declared operations' types; it holds no value at runtime. */
  readonly [operationsKey]?: Ops;
  /** The declared key's type; it holds no value at runtime. */
  readonly [nodeKeyKey]?: K;
  /** The declared params' type; it holds no value at runtime. */
  readonly [paramsKey]?: P;
  /** The declared refresh's type; it holds no value at runtime. */
  readonly [refreshKey]?: R;
  /** The declared validity policy; it holds no value at runtime. */
  readonly [validityKey]?: V;
}

/** The key a node class's body checks sit under. */
export declare const checkedKey: unique symbol;

/** What a node class whose bodies all have their shape reads as. */
export interface BodiesAllowed {
  readonly operations: Readonly<Record<string, true>>;
  readonly refresh: true;
  readonly live: true;
}

/** The checks of a node's bodies, each resolved only when the class is used. */
export interface BodiesChecked<Ops, R, L> {
  readonly operations: { readonly [Name in keyof Ops]: OperationChecked<Ops[Name]> };
  readonly refresh: RefreshChecked<R>;
  readonly live: LiveChecked<L>;
}

/** The key a node class's operation types sit under. */
export declare const operationsKey: unique symbol;

/** The key a node class's key type sits under. */
export declare const nodeKeyKey: unique symbol;

/** The key a node class's params type sits under. */
export declare const paramsKey: unique symbol;

/** The key a node class's refresh type sits under. */
export declare const refreshKey: unique symbol;

/** The key a node class's validity policy sits under. */
export declare const validityKey: unique symbol;

/** The operations of a node that declares none. */
export type NoOperations = Readonly<Record<never, never>>;

/**
 * What a node is, the first argument of the node factory: types and plain data, no Effect. Every
 * type the node's bodies read is fixed here, so the behavior beside it is typed without generics.
 */
export interface NodeDeclaration<
  A,
  Deps,
  K,
  P = undefined,
  V extends ResultValidity = StaticValidity,
> {
  /** The node's name, for tools and messages. */
  readonly name: string;
  /**
   * The node's key: `Key.singleton()` for one instance per runtime, or `Key.structure<{ ... }>()`
   * for one instance per key, every field of it naming the instance.
   */
  readonly key: KeyType<K>;
  /** The type of the value the node's acquire answers: `Frond.Result.type<R>()`. */
  readonly result: ResultType<A>;
  /**
   * The nodes this node reads before its acquire runs, by the name its acquire reads each under:
   * a function of the instance's key, so a class may name one declared below it, and a keyed
   * node may name the key of each dependency from its own. Only `key` declares the key's type.
   */
  readonly dependencies?: DeclaredDependencies<NoInfer<K>, Deps>;
  /**
   * The node's first params, read once per instance from its key: plain data, as a key is. Its
   * acquire takes them until a refresh hands it others. A node that declares params declares a
   * refresh, the one way to change them.
   */
  readonly params?: DeclaredParams<NoInfer<K>, P>;
  /**
   * How the node's value goes stale: `{ policy: "static" }`, the default, never; `{ policy:
   * "manual" }` once the app marks it stale; `{ policy: "timeBound", staleAfter }` once
   * `staleAfter` has passed since it landed, noticed by a read. A read of a stale node answers the
   * value it holds at once and starts one refresh, so a node whose policy is not `static`
   * declares a refresh.
   */
  readonly resultValidity?: V;
}

/**
 * What a node does, the second argument of the node factory: its Effect bodies, each declared
 * with its body first and its options after.
 */
export interface NodeBehavior<
  A,
  AcquireFailure,
  Ops,
  Deps,
  K,
  P = undefined,
  Rf = undefined,
  Lv = never,
> {
  /**
   * Opens an incarnation: `Frond.Acquire(body, { timeout })`. What the body adds to its
   * scope is released when the incarnation ends, by an evict or by the runtime's stop.
   */
  readonly acquire: Acquire<NoInfer<A>, AcquireFailure, Uninferred<Deps>, NoInfer<K>, NoInfer<P>>;
  /**
   * The node's operations, each `Frond.Operation(body, options)`, keyed by the name a consumer
   * calls.
   */
  readonly operations?: Ops;
  /**
   * The node's refresh, `Frond.Refresh(body, { timeout })`. It fetches again into the result the
   * acquire made, under the params it aims at.
   */
  // The union's second half hands `Frond.Refresh` its context: a bare type parameter hands none.
  readonly refresh?:
    | Rf
    | RefreshFor<NoInfer<A>, DependencyViews<Uninferred<Deps>>, NoInfer<K>, NoInfer<P>>;
  /**
   * The node's live work, `Frond.Live(body)`, started once per incarnation when its acquire lands
   * `Ready` and ended with the incarnation. Every Effect it yields fails with `never`: the body
   * handles its own failures. It writes the result with `ctx.update`; it changes nothing of the
   * node's lifecycle. The runtime provides the realm as sorus-effect's `RealmService`, so programs
   * such as `watchScoped` and `fromStream` run in it.
   */
  readonly live?:
    | Lv
    | LiveFor<NoInfer<A>, DependencyViews<Uninferred<Deps>>, NoInfer<K>, NoInfer<P>>;
}

/**
 * `Deps`, never inferred from where it is used: only the `dependencies` field declares it. The
 * conditional resolves once `Deps` is known, so a message prints the dependencies themselves rather
 * than `NoInfer<...>` around them.
 */
type Uninferred<Deps> = NoInfer<Deps> extends infer Declared ? Declared : never;

/** The validity of a node that declares none. */
type StaticValidity = { readonly policy: "static" };

// A constraint `P extends PlainData<P>` would be circular, so the check sits in the parameters:
// params that are not plain data, or not a plain object at the top as the runtime takes them, ask
// for an argument no value can fill. `any` is tested first, since it would also read as no params.
type ParamsRefused<P> = 0 extends 1 & P
  ? [paramsAreNotPlainData: never]
  : [P] extends [undefined]
    ? []
    : [P] extends [PlainData<P>]
      ? [P] extends [PlainObject<P>]
        ? []
        : [paramsAreNotAPlainObject: never]
      : [paramsAreNotPlainData: never];

/** The name a node's refresh takes in its lane, which no operation may take. */
export const refreshName = "refresh";

/**
 * Answers a node's name, or throws when it cannot name the node in tools and messages: one that is
 * not a string, is empty, or holds whitespace. The factory uses the name it answers, read once.
 */
const nameChecked = (name: unknown): string => {
  if (typeof name !== "string") {
    throw new TypeError(`frond: node name ${String(name)} must be a string`);
  }
  // `\s` misses NEXT LINE, which Unicode counts as whitespace.
  if (name === "" || /[\s\p{White_Space}]/u.test(name)) {
    throw new TypeError(
      `frond: node name ${JSON.stringify(name)} must be non-empty and contain no whitespace`
    );
  }
  return name;
};

/**
 * Makes the base class of a node from what it is and what it does:
 * `Frond.Node({ name, key, result, ... }, { acquire, operations, ... })`. The two stay apart so
 * TypeScript fixes the declared types before it types the bodies.
 */
export const Node = <
  A,
  AcquireFailure,
  Ops extends Operations<
    NoInfer<A>,
    DependencyViews<Uninferred<Deps>>,
    NoInfer<K>,
    NoInfer<P>,
    NoInfer<V["policy"]>
  > = NoOperations,
  Deps extends Dependencies = NoDependencies,
  K = undefined,
  P = undefined,
  V extends ResultValidity = StaticValidity,
  // `never` while the node declares no refresh.
  Rf extends RefreshFor<
    NoInfer<A>,
    DependencyViews<Uninferred<Deps>>,
    NoInfer<K>,
    NoInfer<P>
  > = never,
  // `never` while the node declares no live body.
  Lv extends LiveFor<NoInfer<A>, DependencyViews<Uninferred<Deps>>, NoInfer<K>, NoInfer<P>> = never,
>(
  // A host's bag, typed by its declaration of `NodeMeta`, rides beside the declaration.
  declaration: NodeDeclaration<A, Deps, K, P, V> & MetaField<NodeMeta>,
  // A node whose value may go stale declares a refresh, which a stale read starts.
  behavior: NodeBehavior<A, AcquireFailure, Ops, Deps, K, P, Rf, Lv> &
    ([V["policy"]] extends ["static"] ? unknown : { readonly refresh: unknown }),
  ..._refused: ParamsRefused<P>
): NodeClass<
  A,
  // A node class's constructor may throw, which fails the acquire that answered its result.
  AcquireFailure | DependencyFailureOf<Deps> | NodeConstructionFailed,
  Ops,
  K,
  P,
  [Rf] extends [never] ? undefined : Rf,
  V["policy"],
  DependencyViews<Deps>,
  BodiesChecked<Ops, Rf, Lv>
> => {
  const spec = { ...declaration, ...behavior };
  const name = nameChecked(spec.name);
  // Each declared operation is the function `Frond.Operation` made, typed whole for its consumers.
  const operations = Object.entries(spec.operations ?? {}) as unknown as Array<
    [
      string,
      Operation<A, never, unknown, unknown, DependencyViews<Uninferred<Deps>>, K, P, V["policy"]>,
    ]
  >;
  if (operations.some(([operationName]) => operationName === refreshName)) {
    throw new TypeError(
      `frond: node ${name} declares an operation named ${refreshName}, a name its refresh takes`
    );
  }
  const acquire = spec.acquire;
  const refresh = spec.refresh;
  if (spec.params !== undefined && refresh === undefined) {
    throw new TypeError(
      `frond: node ${name} declares params but no refresh, so nothing can change them`
    );
  }
  const resultValidity = validityRuleOf(spec.resultValidity, refresh !== undefined, `node ${name}`);
  const live = spec.live;
  const definition: Definition<A, AcquireFailure | DependencyFailureOf<Deps>> = {
    name,
    key: spec.key[keyDeclarationKey],
    // The runtime hands `dependencies` the frozen copy of the key the instance was named with,
    // which `handle` and `Dependency.on` typed as `K`.
    ...(spec.dependencies === undefined
      ? {}
      : { dependencies: spec.dependencies as (key: unknown) => Deps }),
    // The runtime builds one view per name `dependencies` declares, from the class it names, and
    // hands the key typed as `K` above and the params' canonical copy, which `params` typed as `P`.
    acquire: acquire as unknown as Definition<A, AcquireFailure>["acquire"],
    ...(acquire.closeTimeout === undefined ? {} : { closeTimeout: acquire.closeTimeout }),
    opaqueAcquire: acquire.opaque,
    // Each body is kept with its input erased: the handle's call types the input, and the runtime
    // hands each body the input its own call was made with.
    operations: new Map(
      operations.map(([name, declared]): [string, OperationDefinition<A>] => [
        name,
        {
          body: declared as OperationDefinition<A>["body"],
          admission: declared.admission,
          opaque: declared.opaque,
          // The checker is built once per class, not once per call.
          ...(declared.input === undefined
            ? {}
            : { input: declared.input, accepts: Schema.is(declared.input) }),
        },
      ])
    ),
    // The runtime hands `params` the frozen copy of the key, typed as `K` above, and hands every
    // body the params' canonical copy, which `params` typed as `P`.
    ...(spec.params === undefined ? {} : { params: spec.params as (key: unknown) => unknown }),
    ...(refresh === undefined
      ? {}
      : {
          refresh: {
            body: refresh as RefreshDefinition<A>["body"],
            opaque: opaqueOf(refresh),
          },
        }),
    resultValidity,
    // The live body's failure is `never` by `Live`'s bound. The runtime hands it the views,
    // key, and params the acquire was typed with.
    ...(live === undefined
      ? {}
      : {
          live: {
            body: live as LiveDefinition<A>["body"],
            opaque: opaqueOf(live),
          },
        }),
  };
  // The class `Frond.Node` answers is the base each node class extends; the casts restore the
  // types the definition was erased from.
  const node = class extends NodeBase {
    static readonly [definitionKey] = definition;
  };
  // The bag is kept apart from the definition, so nothing the runtime reads can see it.
  keepMeta(node, name, (declaration as { readonly meta?: unknown }).meta);
  return node as unknown as NodeClass<
    A,
    AcquireFailure | DependencyFailureOf<Deps> | NodeConstructionFailed,
    Ops,
    K,
    P,
    [Rf] extends [never] ? undefined : Rf,
    V["policy"],
    DependencyViews<Deps>,
    BodiesChecked<Ops, Rf, Lv>
  >;
};

/** The value a node class's acquire answers. */
export type ResultOf<N> =
  N extends NodeClass<infer A, infer _E, infer _Ops, infer _K, infer _P, infer _R, infer _V>
    ? A
    : never;

/** A node class's key, `undefined` for a singleton. */
export type KeyOf<N> = N extends { readonly [nodeKeyKey]?: infer K } ? K : never;

/** A node class's operations as a handle and an instance hold them. */
export type OperationsOf<N> =
  N extends NodeClass<infer _A, infer E, infer Ops, infer _K, infer _P, infer _R, infer _V>
    ? Calls<Ops, E>
    : never;

/** The operations a node class declares, as its spec wrote them. */
type DeclaredOf<N> = N extends { readonly [operationsKey]?: infer Ops } ? Ops : never;

/** The input of a node class's operation `Name`. */
export type OperationInput<N, Name extends keyof DeclaredOf<N>> =
  Shaped<DeclaredOf<N>[Name]> extends Operation<
    infer _A,
    infer Input,
    infer _Output,
    infer _Failure,
    infer _Views,
    infer _K,
    infer _P,
    infer _V
  >
    ? Input
    : never;

/** The output of a node class's operation `Name`. */
export type OperationOutput<N, Name extends keyof DeclaredOf<N>> =
  Shaped<DeclaredOf<N>[Name]> extends Operation<
    infer _A,
    infer _Input,
    infer Output,
    infer _Failure,
    infer _Views,
    infer _K,
    infer _P,
    infer _V
  >
    ? Output
    : never;
