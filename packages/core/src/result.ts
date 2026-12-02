// A node names the type of the value its acquire answers: `result: Frond.Result.type<R>()`. The
// node's parts are declared flat beside it, `acquire: Frond.Acquire(body, options)` and
// `operations: { name: Frond.Operation(body, options) }`, and TypeScript types each body's
// `ctx.result` from this declaration: a result inferred from the acquire's body, which reads its
// own `ctx`, would reach the operations beside it as `unknown`.

/** The key the declared result type sits under; it holds no value at runtime. */
export declare const resultTypeKey: unique symbol;

/** A node's declared result type, as `Result.type` makes it. */
export interface ResultType<A> {
  // A function of `A` both ways, so a declaration of one type is never taken for another.
  readonly [resultTypeKey]?: (value: A) => A;
}

/** Declares the type of the value a node's acquire answers; the node reads nothing from it. */
export const type = <A>(): ResultType<A> => ({});
