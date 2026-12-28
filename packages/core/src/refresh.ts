// A node's refresh fetches its value again into the result its acquire made, without a new
// incarnation: `refresh: Frond.Refresh(function* (ctx) { ... }, { timeout })`. Its body runs in the
// node's lane as a `latest` operation named `refresh` does, whose input is the params it aims at:
// it joins a refresh in flight that aims at the same params and supersedes one that aims elsewhere.
// It reads the params it aims at as `ctx.params` and the landed params from `ctx.self<T>().params`.
// It writes the result's boxes with `ctx.update`, which holds them back until the refresh lands.
// A refresh is handed the whole params it aims at, or none to fetch again at the params already in
// flight, else at the landed ones. The params it aimed at become the node's params once it
// succeeds; a refresh that fails or is interrupted leaves them as they were. A refresh of a node
// with no incarnation is that node's acquire instead: it sets the params at once, and they stay
// however the acquire ends.
import type { Computed, Read, Write } from "@frondruntime/sorus-effect";
import type { Effect, Scope } from "effect";
import type { DependencyViews, NoDependencies } from "./dependency";
import {
  type BodyChecked,
  type DeclaredOutsideItsNode,
  type FailureYielded,
  generated,
  type OperationContext,
  type YieldedOf,
} from "./operation";
import type { Fault, ReadError } from "./runtime/answer";
import { bounded, type TimedOutOf, type Timeout, timeoutOf } from "./timeout";
import type { ValidityState } from "./validity";

/**
 * What a refresh body is handed. `ctx.params` holds the aimed params, and
 * `ctx.self<T>().params` is the Sorus computed of the landed params.
 */
export interface RefreshContext<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> extends Omit<OperationContext<A, Views, K, P>, "validity" | "revision"> {
  /** The node's live validity, including marks made while the refresh body runs. */
  readonly validity: { readonly state: Computed<ValidityState> };
  /**
   * Writes boxes of the result into the refresh's stage: nothing shows until the refresh succeeds,
   * and a refresh that does not land leaves every box as it was. The recipe runs now and again as
   * the stage lands, over the realm's values then, so it is a function of its `read`.
   */
  readonly update: (recipe: (read: Read, write: Write) => undefined) => void;
}

/** What a refresh takes beside its body, as an acquire does. */
export interface RefreshOptions<T = Timeout> {
  /**
   * How long the body may run once the lane runs it: past it, the body is interrupted and the
   * refresh fails with `TimedOut`, leaving the params as they were. Every refresh declares its
   * own, never the acquire's: a refresh of a node with no incarnation is its acquire, which the
   * acquire's timeout bounds.
   */
  readonly timeout: T;
  /**
   * `"opaque"` replaces a defect that ends this body, before any report, span, log line, devtools
   * event or caller sees it, with one error naming the node and the body, such as
   * `Room.refresh crashed`, which carries no message, cause or stack from the original. The
   * defect is still filed, with its node, body and span. Typed failures are untouched.
   */
  readonly defects?: "opaque";
}

/** A node's refresh, typed by the node's result, its dependency views, its key, and its params. */
// A function type, so the node hands the body its context, as an operation's call signature does.
export type Refresh<
  A,
  Failure,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> = (ctx: RefreshContext<A, Views, K, P>) => Effect.Effect<void, Failure, Scope.Scope>;

/**
 * A node's refresh as a consumer calls it: with the whole params it aims at, with none to fetch
 * again at the params in flight, else the landed ones, the only way for a node that declares no
 * params, or with a function of the params that land before its turn, such as the next page. A
 * function queues behind every refresh in flight and is called as its turn comes; a later refresh
 * handed whole params supersedes it. Answers once the refresh has landed, or why it ended without
 * landing.
 */
export type RefreshCall<P, E = unknown> = [P] extends [undefined]
  ? () => Effect.Effect<void, ReadError<E>>
  : (params?: P | ((landed: P) => P)) => Effect.Effect<void, ReadError<E>>;

declare const refreshBodyKey: unique symbol;
declare const refreshTimeoutKey: unique symbol;

/** A refresh as a node's `refresh` field expects it: only the context it is handed. */
export interface RefreshFor<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> {
  (ctx: RefreshContext<A, Views, K, P>): unknown;
  // Only `Frond.Refresh` answers it, so a function made otherwise is refused at its own line.
  readonly "frond: declare a refresh with Frond.Refresh(body, { timeout })": true;
}

/** A refresh as its node declares it: the body kept whole, so its failure is read only on use. */
export interface RefreshOf<
  F,
  T extends Timeout,
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> extends RefreshFor<A, Views, K, P> {
  readonly [refreshBodyKey]?: F;
  readonly [refreshTimeoutKey]?: T;
}

/** The failure a node's refresh body can end in: none when it declares no refresh. */
export type RefreshFailureOf<R> = R extends {
  readonly [refreshBodyKey]?: infer F;
  readonly [refreshTimeoutKey]?: infer T extends Timeout;
}
  ? FailureYielded<YieldedOf<F>> | TimedOutOf<T>
  : R extends Refresh<infer _A, infer Failure, infer _Views, infer _K, infer _P>
    ? Failure
    : never;

/** Whether a declared refresh's body has the shape a refresh needs; `true` without a refresh. */
export type RefreshChecked<R> = [R] extends [never]
  ? true
  : R extends { readonly [refreshBodyKey]?: infer F }
    ? BodyChecked<
        F,
        Effect.Effect<unknown, unknown, Scope.Scope>,
        "frond: a refresh body is a generator that yields Effects needing only Scope"
      >
    : true;

/**
 * Where a node's refreshes stand: none in flight, one in flight, or the last one failed with
 * `Failed`, or died with `Defect`.
 */
export type RefreshState<E = unknown> =
  | { readonly _tag: "Settled" }
  | { readonly _tag: "Running" }
  | Fault<E>;

/**
 * Declares a node's refresh: `Frond.Refresh(body, { timeout })`, placed in a node's `refresh`
 * field, which types the body's `ctx.result` and `ctx.params` by the node's result and params.
 */
export const Refresh = <
  // `any` keeps TypeScript from reading the body's answer while it types the node's class.
  // biome-ignore lint/suspicious/noExplicitAny: an answer bound of `unknown` reads the body early
  F extends (ctx: never) => any,
  A = DeclaredOutsideItsNode,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  T extends Timeout = Timeout,
>(
  // The intersection hands the body its context, and checks it against nothing but itself.
  // biome-ignore lint/suspicious/noExplicitAny: an answer of `unknown` reads the body early
  body: F & ((ctx: RefreshContext<A, Views, K, P>) => any),
  options: RefreshOptions<T>
): RefreshOf<F, T, A, Views, K, P> => {
  // An options object left out reads as a timeout left out, which `timeoutOf` refuses.
  const timeout = timeoutOf(options?.timeout, "a refresh");
  // The body's shape is checked where the node class is first used, so it is run as it is.
  const generator = body as unknown as (
    ctx: unknown
  ) => Generator<Effect.Effect<unknown, unknown, Scope.Scope>, void, never>;
  // `bounded` adds `TimedOut` unless the refresh runs `"unbounded"`.
  const run = (ctx: unknown) =>
    bounded(
      generated(() => generator(ctx)),
      timeout
    );
  return Object.assign(run, {
    opaque: options.defects === "opaque",
  }) as unknown as RefreshOf<F, T, A, Views, K, P>;
};
