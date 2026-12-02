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
import { type DeclaredOutsideItsNode, generated } from "./operation";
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
> extends RefreshContext<A, Views, K, P> {
  /** Subscribes to a channel of the runtime from this call until this run of the body ends. */
  readonly subscribe: Subscribe;
}

/** A node's live body, typed by the result, dependency views, key and params of its node. */
// A function type, so the node hands the body its context, as an operation's call signature does.
export type Live<A, Views = DependencyViews<NoDependencies>, K = undefined, P = undefined> = (
  ctx: LiveContext<A, Views, K, P>
) => Effect.Effect<void, never, Scope.Scope | RealmService>;

/**
 * Declares a node's live body: `Frond.Live(body)`, placed in a node's `live` field, which types
 * its `ctx`. Every Effect it yields fails with `never`, and requires nothing but `Scope.Scope`, the
 * realm, or a `Context.Reference`, which adds no requirement.
 */
export const Live =
  <
    A = DeclaredOutsideItsNode,
    Yielded extends Effect.Effect<unknown, never, Scope.Scope | RealmService> = never,
    // A part the node does not declare is not inferred, so it takes the default the node takes.
    Views = DependencyViews<NoDependencies>,
    K = undefined,
    P = undefined,
  >(
    body: (ctx: LiveContext<A, Views, K, P>) => Generator<Yielded, void, never>
  ): Live<A, Views, K, P> =>
  (ctx) =>
    // `Yielded`'s bound keeps the failure `never`, which `FailureYielded` cannot reduce to.
    generated<Yielded, void, Scope.Scope | RealmService>(() => body(ctx)) as Effect.Effect<
      void,
      never,
      Scope.Scope | RealmService
    >;
