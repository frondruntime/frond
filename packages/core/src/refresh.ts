// A node's refresh fetches its value again into the result its acquire made, without a new
// incarnation: `refresh: Frond.Refresh(function* (ctx) { ... }, { timeout })`. Its body runs in the
// node's lane as a `latest` operation named `refresh` does, whose input is the params it aims at:
// it joins a refresh in flight that aims at the same params and supersedes one that aims elsewhere.
// It reads the params it aims at as `ctx.params`, and writes the result's boxes with `ctx.update`,
// which holds them back until the refresh lands.
// A refresh is handed the whole params it aims at, or none to fetch again at the params already in
// flight, else at the landed ones. The params it aimed at become the node's params once it
// succeeds; a refresh that fails or is interrupted leaves them as they were. A refresh of a node
// with no incarnation is that node's acquire instead: it sets the params at once, and they stay
// however the acquire ends.
import type { Read, Write } from "@frondruntime/sorus-effect";
import type { Effect, Scope } from "effect";
import type { DependencyViews, NoDependencies } from "./dependency";
import {
  type DeclaredOutsideItsNode,
  type FailureMap,
  type Failures,
  type FailureYielded,
  generated,
  type OperationContext,
} from "./operation";
import type { Fault, ReadError } from "./runtime/answer";
import { bounded, type TimedOutOf, type Timeout, timeoutOf } from "./timeout";

/**
 * What a refresh body is handed: an operation's context but its validity, which the refresh's
 * landing sets, and an `update` that stages writes.
 */
export interface RefreshContext<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> extends Omit<OperationContext<A, Views, K, P>, "validity"> {
  /**
   * Writes boxes of the result into the refresh's stage: nothing shows until the refresh succeeds,
   * and a refresh that does not land leaves every box as it was. The recipe runs now and again as
   * the stage lands, over the realm's values then, so it is a function of its `read`.
   */
  readonly update: (recipe: (read: Read, write: Write) => undefined) => void;
}

/** What a refresh takes beside its body, as an acquire does. */
export interface RefreshOptions<Failure, T = Timeout> {
  /**
   * How each failure of the body is classified; read by the reports. `TimedOut` is among them
   * unless `timeout` is `"unbounded"`.
   */
  readonly failures?: Failures<Failure | TimedOutOf<T>>;
  /**
   * How long the body may run once the lane runs it: past it, the body is interrupted and the
   * refresh fails with `TimedOut`, leaving the params as they were. Every refresh declares its
   * own, never the acquire's: a refresh of a node with no incarnation is its acquire, which the
   * acquire's timeout bounds.
   */
  readonly timeout: T;
}

/** A node's refresh, typed by the node's result, its dependency views, its key, and its params. */
export interface Refresh<
  A,
  Failure,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> {
  // A call signature, so the node hands the body its context, as an operation's.
  (ctx: RefreshContext<A, Views, K, P>): Effect.Effect<void, Failure, Scope.Scope>;
  readonly failures: FailureMap;
}

/**
 * A node's refresh as a consumer calls it: with the whole params it aims at, or with none to fetch
 * again at the params in flight, else the landed ones, the only way for a node that declares no
 * params. Answers once the
 * refresh has landed, or why it ended without landing.
 */
export type RefreshCall<P, E = unknown> = [P] extends [undefined]
  ? () => Effect.Effect<void, ReadError<E>>
  : (params?: P) => Effect.Effect<void, ReadError<E>>;

/** The failure a node's refresh body can end in: none when it declares no refresh. */
export type RefreshFailureOf<R> =
  R extends Refresh<infer _A, infer Failure, infer _Views, infer _K, infer _P> ? Failure : never;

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
  A = DeclaredOutsideItsNode,
  Yielded extends Effect.Effect<unknown, unknown, Scope.Scope> = never,
  T extends Timeout = Timeout,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
>(
  body: (ctx: RefreshContext<A, Views, K, P>) => Generator<Yielded, void, never>,
  options: RefreshOptions<FailureYielded<Yielded>, T>
): Refresh<A, FailureYielded<Yielded> | TimedOutOf<T>, Views, K, P> => {
  // An options object left out reads as a timeout left out, which `timeoutOf` refuses.
  const timeout = timeoutOf(options?.timeout, "a refresh");
  // `bounded` adds `TimedOut` unless the refresh runs `"unbounded"`, which `TimedOutOf` types.
  const run = (ctx: RefreshContext<A, Views, K, P>) =>
    bounded(
      generated(() => body(ctx)),
      timeout
    ) as Effect.Effect<void, FailureYielded<Yielded> | TimedOutOf<T>, Scope.Scope>;
  return Object.assign(run, { failures: options?.failures ?? {} });
};
