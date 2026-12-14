// A dependency is a node another node's acquire reads before its body runs. A node declares them
// as `dependencies: Frond.Dependencies(() => ({ transport: Dependency.on(Transport) }))`, a
// function so a class can name one declared below it, and its acquire and its operations read each as
// `ctx.dependencies.transport`: the result of the dependency's incarnation, and its operations,
// each call pinned to that incarnation. Every dependency is named through `Dependency.on`, so one
// form reads for every node: a keyed one names its key, `Dependency.on(Shop, { id: key.shopId })`,
// read from the dependent's own key, which `dependencies` is handed, and one without a key names
// none.
import type { Computed } from "@frondruntime/sorus-effect";
import { Data, type Effect } from "effect";
import type { ExactKeyArguments } from "./key";
import type { KeyOf, NodeClass } from "./node";
import type { NodeBase } from "./nodeBase";
import type { RefreshCall } from "./refresh";
import type { ReadError } from "./runtime/answer";
import type { Calls } from "./runtime/runtime";
import type { ErasedValidity, Validity, ValidityPolicy } from "./validity";

/**
 * Any class the node factory made, whatever its types: what a dependency names. An interface, so a
 * message about a dependency prints its name rather than its eight type arguments.
 */
export interface AnyNodeClass
  extends NodeClass<unknown, unknown, unknown, unknown, unknown, unknown, ValidityPolicy> {}

/**
 * A dependency named with its key: what `Dependency.on` answers. It is typed by the class alone,
 * which holds every other type the view reads, so a message about it prints
 * `KeyedDependency<typeof Room>`.
 */
export interface KeyedDependency<C extends AnyNodeClass = AnyNodeClass> {
  /** The dependency's class as it was named, so its view's `node` holds its own members. */
  readonly node: C;
  /** The key that names the dependency's instance; `undefined` for a node without one. */
  readonly key: KeyOf<C>;
}

/** Names a dependency with its key: `Dependency.on(Shop, { id })`, or `Dependency.on(Transport)`. */
export const Dependency = {
  // The class's types are inferred one by one so the key is checked against the class's own.
  on: <
    A,
    E,
    Ops,
    K,
    P,
    R,
    V extends ValidityPolicy,
    C extends NodeClass<A, E, Ops, K, P, R, V>,
    G extends K = K,
  >(
    node: C & NodeClass<A, E, Ops, K, P, R, V>,
    ...key: ExactKeyArguments<K, G>
  ): KeyedDependency<C> =>
    // `KeyArguments<K>` is `[]` only where `K` is `undefined`, so the first argument is the key.
    ({ node, key: key[0] as KeyOf<C> }),
} as const;

/**
 * What `Frond.Dependencies(...)` answers, and the only function a node's `dependencies` field
 * takes: a bare function is refused by the member below, whose name says what to write.
 */
export interface DeclaredDependencies<K, Deps> {
  (key: K): Deps;
  readonly "frond: declare dependencies with Frond.Dependencies((key) => ...)": true;
}

/**
 * Declares a node's dependencies: `dependencies: Frond.Dependencies((key) => ({ ... }))`. The call
 * types `key` from the node before TypeScript reads any body, which a bare function does not once
 * a body reads its own class.
 */
export const declareDependencies = <K, Deps>(
  declare: (key: K) => Deps
): DeclaredDependencies<K, Deps> => declare as unknown as DeclaredDependencies<K, Deps>;

/**
 * The dependencies a node declares, by the name its acquire reads each under, each named through
 * `Dependency.on`.
 */
export type Dependencies = Readonly<Record<string, KeyedDependency>>;

/** The dependencies of a node that declares none. */
export type NoDependencies = Readonly<Record<never, never>>;

/** The failure a node's dependencies add to its acquire's: none when it declares none. */
export type DependencyFailureOf<Deps> = [keyof Deps] extends [never] ? never : DependencyFailed;

/**
 * One dependency as its dependent sees it: the incarnation's result, its operations, its params, its
 * validity, and its refresh when it declares one.
 */
export type DependencyView<
  A,
  Ops,
  P = undefined,
  R = undefined,
  V extends ValidityPolicy = "static",
  I = NodeBase<A>,
> = {
  /** The value the dependency's incarnation answered. */
  readonly result: A;
  /** The dependency's node class instance for that incarnation, which holds `result`. */
  readonly node: I;
  /**
   * The dependency's operations. Each call reaches the incarnation this view was built over, and
   * answers `Interrupted` with `Evicted` at once once that incarnation is closing or ended.
   */
  readonly operations: Calls<Ops>;
  /** The dependency's params, a Sorus computed, as its handle reads them. */
  readonly params: Computed<P>;
  /**
   * The dependency's validity. Its `invalidate` is pinned as its operations are: once the
   * incarnation this view was built over is closing or ended, it does nothing.
   */
  readonly validity: Validity<V>;
} & ([R] extends [undefined]
  ? unknown
  : {
      /**
       * Refreshes the dependency, pinned as its operations are: once the incarnation this view was
       * built over is closing or ended, it answers `Interrupted` with `Evicted` at once.
       */
      readonly refresh: RefreshCall<P>;
    });

/**
 * One node as a dependent sees it, typed by its class: `Frond.ViewOf<typeof Session>`, for a
 * helper that takes the view an acquire and a refresh are both handed.
 */
export type ViewOf<N> =
  N extends NodeClass<infer A, infer _E, infer Ops, infer _K, infer P, infer R, infer V>
    ? DependencyView<A, Ops, P, R, V, InstanceType<N>>
    : never;

/** The views of a node's declared dependencies, by the name it declared each under. */
export type DependencyViews<Deps> = {
  readonly [Name in keyof Deps]: Deps[Name] extends KeyedDependency<infer C> ? ViewOf<C> : never;
};

/** A view as the runtime builds it, whatever node it was declared for. */
export interface ErasedView {
  readonly result: unknown;
  readonly node: NodeBase;
  readonly operations: Readonly<
    Record<string, (input: unknown) => Effect.Effect<unknown, ReadError>>
  >;
  readonly params: Computed<unknown>;
  readonly validity: ErasedValidity;
  /** Present only for a dependency that declares a refresh. */
  readonly refresh?: (params?: unknown) => Effect.Effect<void, ReadError>;
}

/** The views the runtime hands an acquire or a body, by the name each was declared under. */
export type ErasedViews = Readonly<Record<string, ErasedView>>;

/** A dependency's acquire failed, so its dependent's acquire could not start. */
export class DependencyFailed extends Data.TaggedError("DependencyFailed")<{
  /** The failed dependency's node name. */
  readonly dependency: string;
  /** What the dependency's acquire failed with. */
  readonly failure: unknown;
}> {}

/**
 * The declared dependencies reach a node again: a defect, raised before any acquire body on the
 * path runs. The path names each node from the first repeat back to it.
 */
export class DependencyCycle extends Data.TaggedError("DependencyCycle")<{
  readonly path: ReadonlyArray<string>;
  readonly message: string;
}> {
  constructor(args: { readonly path: ReadonlyArray<string> }) {
    super({ path: args.path, message: args.path.join(" -> ") });
  }
}
