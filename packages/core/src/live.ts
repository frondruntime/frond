// A node's live work: `live: Frond.Live(function* (ctx) { ... })` beside its acquire. It takes no
// options: it has no timeout, no admission, and no failures to classify. The body starts once its
// incarnation's acquire has landed `Ready`, and never delays it. It runs in a scope of its own that
// stays open until the incarnation ends, so a body may register work, such as Sorus's
// `Program.whileObserved`, and return. The incarnation's end, by an evict, a cascade, or the
// runtime's stop, closes the live scope before the acquire's own finalizers run. A refresh that
// lands other params closes it and starts the body again with them. The body runs with the
// runtime's realm as sorus-effect's `RealmService`, so a program that reads the realm from the
// context, such as a schema decode that makes boxes or a model, needs nothing provided by hand.
//
// Live work cannot fail: every Effect it yields fails with `never`, so the author handles each
// failure, a dependency call's included, and owns any retry or resubscription. The demand it
// follows is the author's too. It writes the result's boxes with `ctx.update` and may call its
// dependencies' operations, but it changes nothing of the node's own lifecycle: it takes no turn in
// the lane, and its writes are not ordered with an operation's. A defect is reported through the
// runtime's scheduler and closes the live scope; the body stays stopped until a landed refresh or
// the next incarnation starts it again.
//
// A live body may subscribe to a channel: the subscription receives from the call on and ends with
// the run, when a landed refresh starts the body again or the incarnation ends.
import type { RealmService } from "@frondruntime/sorus-effect";
import type { Effect, Scope } from "effect";
import type { Subscribe } from "./channel";
import type { DependencyViews, NoDependencies } from "./dependency";
import { type BodyChecked, type DeclaredOutsideItsNode, generated } from "./operation";
import type { RefreshContext } from "./refresh";

/**
 * What a live body is handed: an operation's context with `Realm.update` on its realm, as a refresh's is,
 * and a subscribe. Its params are those the instance holds as the body starts.
 */
export interface LiveContext<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
> extends Omit<RefreshContext<A, Views, K, P>, "validity"> {
  /** Subscribes to a channel of the runtime from this call until this run of the body ends. */
  readonly subscribe: Subscribe;
}

/** A node's live body, typed by the result, dependency views, key and params of its node. */
// A function type, so the node hands the body its context, as an operation's call signature does.
export type Live<A, Views = DependencyViews<NoDependencies>, K = undefined, P = undefined> = (
  ctx: LiveContext<A, Views, K, P>
) => Effect.Effect<void, never, Scope.Scope | RealmService>;

declare const liveBodyKey: unique symbol;

/** What a live body may take beside it. */
export interface LiveOptions {
  /**
   * `"opaque"` replaces a defect that ends this body, before any report, span, log line, devtools
   * event or caller sees it, with one error naming the node and the body, such as
   * `Room.refresh crashed`, which carries no message, cause or stack from the original. The
   * defect is still filed, with its node, body and span. Typed failures are untouched.
   */
  readonly defects?: "opaque";
}

/** A live body as a node's `live` field expects it: only the context it is handed. */
export interface LiveFor<A, Views = DependencyViews<NoDependencies>, K = undefined, P = undefined> {
  (ctx: LiveContext<A, Views, K, P>): unknown;
  // Only `Frond.Live` answers it, so a function made otherwise is refused at its own line.
  readonly "frond: declare a live body with Frond.Live(body)": true;
}

/** A live body as its node declares it: the body kept whole, so its yields are read only on use. */
export interface LiveOf<F, A, Views = DependencyViews<NoDependencies>, K = undefined, P = undefined>
  extends LiveFor<A, Views, K, P> {
  readonly [liveBodyKey]?: F;
}

/** Whether a declared live body cannot fail and needs only its scope or the realm. */
export type LiveChecked<L> = [L] extends [never]
  ? true
  : L extends { readonly [liveBodyKey]?: infer F }
    ? BodyChecked<
        F,
        Effect.Effect<unknown, never, Scope.Scope | RealmService>,
        "frond: a live body yields only Effects that cannot fail and need only Scope or the realm"
      >
    : true;

/**
 * Declares a node's live body: `Frond.Live(body)`, placed in a node's `live` field, which types
 * its `ctx`. Every Effect it yields fails with `never`, and requires nothing but `Scope.Scope`, the
 * realm, or a `Context.Reference`, which adds no requirement. The body's shape is checked where
 * the node class is first used.
 */
export const Live = <
  // `any` keeps TypeScript from reading the body's answer while it types the node's class.
  // biome-ignore lint/suspicious/noExplicitAny: an answer bound of `unknown` reads the body early
  F extends (ctx: never) => any,
  A = DeclaredOutsideItsNode,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
>(
  // The intersection hands the body its context, and checks it against nothing but itself.
  // biome-ignore lint/suspicious/noExplicitAny: an answer of `unknown` reads the body early
  body: F & ((ctx: LiveContext<A, Views, K, P>) => any),
  options?: LiveOptions
): LiveOf<F, A, Views, K, P> => {
  const generator = body as unknown as (
    ctx: unknown
  ) => Generator<Effect.Effect<unknown, never, Scope.Scope | RealmService>, void, never>;
  const run = (ctx: unknown) =>
    generated<
      Effect.Effect<unknown, never, Scope.Scope | RealmService>,
      void,
      Scope.Scope | RealmService
    >(() => generator(ctx));
  return Object.assign(run, {
    opaque: options?.defects === "opaque",
  }) as unknown as LiveOf<F, A, Views, K, P>;
};
