// An operation is a node's one change concept: an Effect body that runs in the node's lane, one
// call at a time, under the admission it declares. A change with no I/O needs no operation: it is a
// method on the result that writes the result's boxes with Sorus's `update`, at once. A body writes
// the result's boxes with `ctx.update`, which holds them back until the call lands, so a call that
// fails, times out, is interrupted, or is superseded leaves no half-written value. A write through
// a result method stays unstaged and shows at once, for a body that wants its progress seen.
//
// A node declares them as `operations: { name: Frond.Operation(body, { admission, timeout }) }`.
// Each body's `ctx.result` takes its type from the node's declared `result`, which the node
// passes in as it types the record. The body comes first, and
// its one input is its second parameter. The body runs in a
// scope of its call's own, so it may require `Scope.Scope`: what it adds is released as it ends,
// and an evict interrupts it. The `failures` map is typed against the tags the body can fail with and stored as declared.
// The required `timeout` bounds the body's run and adds `TimedOut` to its failures, unless it is
// `"unbounded"`.
import type { Read, Realm, Write } from "@frondruntime/sorus-effect";
import { type Cause, Effect, type Scope } from "effect";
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
   * The node class's instance for the incarnation, typed as the base `Frond.Node` made: a cast
   * to the class reaches the members it declares.
   */
  readonly node: NodeBase<A, Views, K, P>;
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
   * sees the stage, a read elsewhere sees the boxes as they are. Each recipe runs now and again as
   * the stage lands, over the realm's values then, so it is a function of its `read`.
   */
  readonly update: (recipe: (read: Read, write: Write) => undefined) => void;
  /**
   * The node's own validity: its `invalidate` marks the value this body's incarnation holds stale,
   * and does nothing once that incarnation has ended; its `confirm` makes the value current as
   * this call lands.
   */
  readonly validity: OperationValidity<V>;
}

/** Whether a new attempt the host starts can succeed. */
export type Recovery = "retry" | "terminal" | "none" | "unknown";

/** Where a failure goes: to the error tracker, counted only, or nowhere. */
export type Reporting = "report" | "expected" | "silent";

type TagOf<Failure> = Failure extends { readonly _tag: infer Tag extends string } ? Tag : never;

// An error's own fields: never its message, its tag, or what every Effect error has.
type FieldOf<Failure> = Exclude<keyof Failure, keyof Cause.YieldableError | "_tag"> & string;

/** One tag's entry: its two axes, the fields safe to send, and its fingerprint group. */
export interface FailureEntry<Field extends string> {
  readonly recovery: Recovery;
  readonly report: Reporting;
  readonly fields?: ReadonlyArray<Field>;
  readonly group?: string;
}

/** The entry for a failure no tag names; its fields are not known, so none is sent. */
export interface DefaultEntry {
  readonly recovery: Recovery;
  readonly report: Reporting;
  readonly group?: string;
}

type Entries<Failure> = {
  readonly [Tag in TagOf<Failure>]: FailureEntry<FieldOf<Extract<Failure, { readonly _tag: Tag }>>>;
};

/**
 * The `failures` map of a body failing with `Failure`: any of its tags, with or without a
 * `default`. The type is no conditional on `Failure`: one fixes the body's type parameters before
 * an inline body is inferred, so its `ctx` and input would read `unknown`.
 */
export type Failures<Failure> = Partial<Entries<Failure>> & { readonly default?: DefaultEntry };

/** A `failures` map as the runtime keeps it, whatever body it was declared for. */
export type FailureMap = Readonly<Record<string, FailureEntry<string> | DefaultEntry | undefined>>;

/** What an operation takes beside its body. */
export interface OperationOptions<Failure, T = Timeout> {
  /** What a call does when another call of the node runs or waits. Every operation names one. */
  readonly admission: Admission;
  /**
   * How each failure of the body is classified; read by the reports. `TimedOut` is among them
   * unless `timeout` is `"unbounded"`.
   */
  readonly failures?: Failures<Failure | TimedOutOf<T>>;
  /**
   * How long the body may run once the lane runs it: past it, the body is interrupted and the call
   * fails with `TimedOut`. Every operation declares one; `"unbounded"` declares none, for a body
   * that waits on a person, which bounds its own requests with `Frond.timeout`.
   */
  readonly timeout: T;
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
  readonly failures: FailureMap;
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

/**
 * Declares an operation: `Frond.Operation(body, { admission, timeout })`, placed in a node's
 * `operations` record, which types its `ctx` by the node's result, dependencies, key, params and
 * validity policy. The input type is the body's second parameter, `void` for a body without one,
 * so the consumer calls it with no argument; `NoInfer` keeps the `operations` record from inferring
 * it.
 */
export const Operation = <
  Output,
  A = DeclaredOutsideItsNode,
  Yielded extends Effect.Effect<unknown, unknown, Scope.Scope> = never,
  Input = void,
  T extends Timeout = Timeout,
  // A part the node does not declare is not inferred, so it takes the default the node takes.
  Views = DependencyViews<NoDependencies>,
  K = undefined,
  P = undefined,
  V extends ValidityPolicy = "static",
>(
  body: (
    ctx: OperationContext<A, Views, K, P, V>,
    input: Input
  ) => Generator<Yielded, Output, never>,
  options: OperationOptions<FailureYielded<Yielded> | TimedOutOf<T>, T>
): Operation<
  A,
  NoInfer<Input>,
  Output,
  FailureYielded<Yielded> | TimedOutOf<T>,
  Views,
  K,
  P,
  V
> => {
  // An options object left out reads as a timeout left out, which `timeoutOf` refuses.
  const timeout = timeoutOf(options?.timeout, "an operation");
  // `bounded` adds `TimedOut` unless the timeout is `"unbounded"`, which `TimedOutOf` types.
  const run = (ctx: OperationContext<A, Views, K, P, V>, input: Input) =>
    bounded(
      generated(() => body(ctx, input)),
      timeout
    ) as Effect.Effect<Output, FailureYielded<Yielded> | TimedOutOf<T>, Scope.Scope>;
  return Object.assign(run, { admission: options.admission, failures: options.failures ?? {} });
};
