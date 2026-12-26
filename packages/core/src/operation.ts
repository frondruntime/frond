// An operation is a node's one change concept: an Effect body that runs in the node's lane, one
// call at a time, under the admission it declares. A change with no I/O needs no operation: it is a
// method on the result that writes the result's boxes with Sorus's `update`, at once. A body writes
// the result's boxes with `ctx.update`, which holds them back until the call lands, so a call that
// fails, times out, is interrupted, or is superseded leaves no half-written value. A write through
// a result method stays unstaged and shows at once, for a body that wants its progress seen. An
// operation declared `optimistic` shows its staged writes while its body runs, as an optimistic
// change: they still land only as the call succeeds, and are taken back otherwise.
//
// A node declares them as `operations: { name: Frond.Operation(body, { admission, timeout }) }`.
// Each body's `ctx.result` takes its type from the node's declared `result`, which the node
// passes in as it types the record. The body comes first, and
// its one input is its second parameter. The body runs in a
// scope of its call's own, so it may require `Scope.Scope`: what it adds is released as it ends,
// and an evict interrupts it. Its failures are classified by their error classes, or by a
// `Frond.Failure.classify` wrap in the body, never by its options.
// The required `timeout` bounds the body's run and adds `TimedOut` to its failures, unless it is
// `"unbounded"`.
import type { Read, Realm, Write } from "@frondruntime/sorus-effect";
import { Effect, type Scope } from "effect";
import type { Publish } from "./channel";
import type { DependencyViews, NoDependencies } from "./dependency";
import type { Admission } from "./kernel/admission";
import type { NodeBase } from "./nodeBase";
import { bounded, type TimedOutOf, type Timeout, timeoutOf } from "./timeout";
import type { OperationValidity, ValidityPolicy } from "./validity";

export type { Admission } from "./kernel/admission";

/**
 * What a body reads as its result when it is declared outside a node's behavior, where nothing
 * types its `ctx`: declare it inside `Frond.Node`'s second argument, or type its `ctx` by hand,
 * such as `ctx: Frond.OperationContext<Result, Views, Key>`. It is never a value, so such a body
 * that reads its result, or is attached to a node without its `ctx` typed, is refused by name.
 */
export interface DeclaredOutsideItsNode {
  readonly "frond: declare this body inside Frond.Node's second argument, or type its ctx": never;
}

/** What an operation body is handed. */
export interface OperationContext<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = ValidityPolicy,
> {
  /** The value the incarnation's acquire answered. */
  readonly result: A;
  /**
   * The node class's instance for the incarnation, typed as the class named:
   * `ctx.self<Room>()`. The type argument is checked only against the base `Frond.Node` made, so
   * a class of the same shape passes; the constraint makes TypeScript finish the class before a
   * body reads its members, so it is not loosened.
   */
  readonly self: <Self extends NodeBase<A, Views, K, P>>() => Self;
  /** The key the instance was named with, as its acquire read it. */
  readonly key: K;
  /** The node's dependencies, as its acquire read them. */
  readonly dependencies: Views;
  /**
   * The node's params as the body starts: a frozen copy; `undefined` for a node without params. A
   * refresh body reads the params it aims at.
   */
  readonly params: P;
  /** The runtime's realm, whose boxes the result holds. */
  readonly realm: Realm;
  /** Publishes a value on a channel of the runtime. */
  readonly publish: Publish;
  /**
   * Writes boxes of the result into the call's stage: nothing shows until the call lands, and then
   * all of it shows in one update, with the validity this body marked, before its caller is
   * answered. A call that fails, times out, is interrupted or superseded, or whose incarnation
   * ends, lands none of it. The body does not see its writes outside its recipes: a recipe's `read`
   * sees the stage, a read elsewhere sees the boxes as they are. An operation declared
   * `optimistic` differs here: its writes show at once to every read at rest, and are taken back if
   * it does not land.
   * An optimistic recipe can read a dependency's pending optimistic writes. A hidden recipe
   * and the replay at commit read confirmed values. Each sees this call's own earlier writes.
   * Keep the recipe a function of its `read`.
   */
  readonly update: (recipe: (read: Read, write: Write) => undefined) => void;
  /**
   * The node's own validity: its `invalidate` marks the value this body's incarnation holds stale,
   * and does nothing once that incarnation has ended; its `confirm` makes the value current as
   * this call lands.
   */
  readonly validity: OperationValidity<V>;
}

/** What an operation takes beside its body, on a node whose validity follows `V`. */
export type OperationOptions<
  T = Timeout,
  V extends ValidityPolicy = ValidityPolicy,
> = OperationBaseOptions<T> &
  ([V] extends [Exclude<ValidityPolicy, "static">]
    ? {
        /**
         * `"always"` marks the node's value stale as every call settles, whatever its end: it
         * succeeds, fails, dies, times out, is interrupted or superseded, or loses its callers.
         * For a body that writes where the value came from, which may have reached the server
         * before it failed. The mark lands in the update that lands or drops the call's staged
         * writes, so a watched node's refresh lands after them. It is pinned to the call's
         * incarnation, and it replaces the body's own `confirm` or `invalidate`. A `static` node
         * has no validity to mark, so it is offered only on a node that may go stale.
         */
        readonly invalidates?: "always";
      }
    : { readonly invalidates?: never });

/** What every operation takes beside its body. */
export interface OperationBaseOptions<T = Timeout> {
  /** What a call does when another call of the node runs or waits. Every operation names one. */
  readonly admission: Admission;
  /**
   * How long the body may run once the lane runs it: past it, the body is interrupted and the call
   * fails with `TimedOut`. Every operation declares one; `"unbounded"` declares none, for a body
   * that waits on a person, which bounds its own requests with `Frond.timeout`.
   */
  readonly timeout: T;
  /**
   * `true` shows the body's `update` writes over earlier visible stages in the same realm.
   * They land as the call succeeds and are taken back if it fails, times out, is interrupted
   * or superseded, or its incarnation ends.
   * Every read at rest sees them meanwhile. A call waiting for the lane shows nothing.
   * A guard in another node's optimistic recipe can throw on a pending value even if this
   * call later rolls back. Omit `optimistic` or set it to `false` on the reading operation
   * to check confirmed values and keep its writes hidden until it lands.
   */
  readonly optimistic?: boolean;
  /**
   * `"opaque"` replaces a defect that ends this body, before any report, span, log line, devtools
   * event or caller sees it, with one error naming the node and the operation, such as
   * `Room.submit crashed`, which carries no message, cause or stack from the original. The
   * defect is still filed, with its node, body and span. Typed failures are untouched.
   */
  readonly defects?: "opaque";
}

/**
 * An operation of a node whose result is `A`, whose dependencies are seen as `Views`, and whose key
 * is `K`, taking `Input` and answering `Output`.
 */
export interface Operation<
  A,
  Input,
  Output,
  Failure,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = ValidityPolicy,
> {
  // A call signature, so a node's `operations` record hands each body its context: TypeScript
  // reads the context from the type the record expects of what `Operation` answers.
  (
    ctx: OperationContext<A, Views, K, P, V>,
    input: Input
  ): Effect.Effect<Output, Failure, Scope.Scope>;
  readonly admission: Admission;
  readonly optimistic: boolean;
  readonly invalidates: boolean;
  readonly opaque: boolean;
}

/** The failure a body that yields `Yielded` can end in, read as `Effect.gen` reads it. */
export type FailureYielded<Yielded> = [Yielded] extends [never]
  ? never
  : [Yielded] extends [Effect.Effect<infer _A, infer E, infer _R>]
    ? E
    : never;

/**
 * Runs a generator body as an Effect. `Effect.gen` reads the failure as `FailureYielded` does; its
 * requirement is a conditional type TypeScript cannot reduce, though `Yielded`'s bound holds it to
 * `R`.
 */
export const generated = <Yielded extends Effect.Effect<unknown, unknown, R>, A, R = Scope.Scope>(
  body: () => Generator<Yielded, A, never>
): Effect.Effect<A, FailureYielded<Yielded>, R> =>
  Effect.gen(body) as Effect.Effect<A, FailureYielded<Yielded>, R>;

declare const bodyKey: unique symbol;
declare const timeoutKey: unique symbol;

/** An operation as a node's `operations` record expects it: only the context it is handed. */
export interface OperationFor<
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = ValidityPolicy,
> {
  // A call signature, so the record hands each body its context, and nothing of its answer.
  (ctx: OperationContext<A, Views, K, P, V>, input: never): unknown;
  readonly admission: Admission;
  // Only `Frond.Operation` answers it, so a function made otherwise is refused at its own line.
  readonly "frond: declare an operation with Frond.Operation(body, { admission, timeout })": true;
}

/** An operation as its node declares it: the body kept whole, so its answer is read only on use. */
export interface OperationOf<
  F,
  T extends Timeout,
  A,
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = ValidityPolicy,
> extends OperationFor<A, Views, K, P, V> {
  readonly [bodyKey]?: F;
  readonly [timeoutKey]?: T;
}

/** What a body kept whole yields. */
export type YieldedOf<F> = F extends (...input: never) => Generator<infer Y, unknown, never>
  ? Y
  : never;
type OutputOfBody<F> = F extends (...input: never) => Generator<unknown, infer R, never>
  ? R
  : never;
// `None`, `void`, for a body without an input, so the consumer calls it with no argument. An input
// parameter left unannotated reads the `never` the helper hands it, and takes no input either.
type InputOfBody<F, None = void> = F extends (ctx: never, ...input: infer I) => unknown
  ? I extends readonly []
    ? None
    : [I[0]] extends [never]
      ? None
      : I[0]
  : never;

/** What a body that is not a generator of Effects needing only a scope reads as where it is used. */
export interface BodyRefused {
  readonly "frond: an operation body is a generator that yields Effects needing only Scope": never;
}

/** A declared operation read as its input, output and failure: resolved where a consumer uses it. */
export type Shaped<O> = O extends {
  readonly [bodyKey]?: infer F;
  readonly [timeoutKey]?: infer T extends Timeout;
}
  ? [YieldedOf<F>] extends [Effect.Effect<unknown, unknown, Scope.Scope>]
    ? F extends (...input: never) => Generator<unknown, unknown, never>
      ? Operation<
          unknown,
          InputOfBody<F>,
          OutputOfBody<F>,
          FailureYielded<YieldedOf<F>> | TimedOutOf<T>
        >
      : BodyRefused
    : BodyRefused
  : O;

/** `true` when a body kept whole is a generator yielding only `Allowed`; else the message. */
export type BodyChecked<F, Allowed, Message> = F extends (...input: never) => infer Answer
  ? 0 extends 1 & Answer
    ? // A body whose declaration already failed reads `any`: it is reported there, not twice.
      true
    : Answer extends Generator<infer Y, unknown, never>
      ? [Y] extends [Allowed]
        ? true
        : Message
      : Message
  : Message;

/** Whether a declared operation's body has the shape an operation needs. */
export type OperationChecked<O> = O extends { readonly [bodyKey]?: infer F }
  ? BodyChecked<
      F,
      Effect.Effect<unknown, unknown, Scope.Scope>,
      "frond: an operation body is a generator that yields Effects needing only Scope"
    >
  : true;

/**
 * Declares an operation: `Frond.Operation(body, { admission, timeout })`, placed in a node's
 * `operations` record, which types its `ctx` by the node's result, dependencies, key, params and
 * validity policy. The body is kept whole: its input (its second parameter, `void` for a body
 * without one), output and failure are read only where a consumer uses the operation, so a body
 * may answer members of its own class, read with `ctx.self<Room>()`.
 */
export const Operation = <
  // `any` keeps TypeScript from reading the body's answer while it types the node's class.
  // biome-ignore lint/suspicious/noExplicitAny: an answer bound of `unknown` reads the body early
  F extends (ctx: never, input: never) => any,
  A = DeclaredOutsideItsNode,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = "static",
  T extends Timeout = Timeout,
>(
  // The intersection hands the body its context, and checks it against nothing but itself.
  // biome-ignore lint/suspicious/noExplicitAny: an answer of `unknown` reads the body early
  body: F & ((ctx: OperationContext<A, Views, K, P, V>, input: never) => any),
  options: OperationOptions<T, V>
): OperationOf<F, T, A, Views, K, P, V> => {
  // An options object left out reads as a timeout left out, which `timeoutOf` refuses.
  const timeout = timeoutOf(options?.timeout, "an operation");
  // The body's shape is checked where the node class is first used, so it is run as it is.
  const generator = body as unknown as (
    ctx: unknown,
    input: unknown
  ) => Generator<Effect.Effect<unknown, unknown, Scope.Scope>, unknown, never>;
  // `bounded` adds `TimedOut` unless the timeout is `"unbounded"`.
  const run = (ctx: unknown, input: unknown) =>
    bounded(
      generated(() => generator(ctx, input)),
      timeout
    );
  return Object.assign(run, {
    admission: options.admission,
    optimistic: options.optimistic === true,
    invalidates: options.invalidates === "always",
    opaque: options.defects === "opaque",
  }) as unknown as OperationOf<F, T, A, Views, K, P, V>;
};
