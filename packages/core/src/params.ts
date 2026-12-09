// A node's params are the inputs of its fetch that are not part of its identity: a page, a filter,
// a sort. A node declares its first params as `params: Frond.Params((key) => ({ page: 1 }))`, read
// once per instance from its key, and its refresh is the one way to change them: `refresh({ page:
// 2 })` aims at the whole params it is handed, never a patch of them. Params are plain data, compared by
// value, in the canonical form a key takes.
import { plainText } from "./key";

/**
 * The params text of a node's params: the text two params that hold the same data share. Throws a
 * `TypeError` when they are not a plain object of plain data.
 */
export const paramsText = (params: unknown): string => plainText("params", params);

/** Keeps a node's params in a hook's arguments: the hook reads the node and sets no params. */
const keep: unique symbol = Symbol("Frond.Params.keep");

/**
 * What `Frond.Params(...)` answers, and the only function a node's `params` field takes: a bare
 * function is refused by the member below, whose name says what to write.
 */
export interface DeclaredParams<K, P> {
  (key: K): P;
  readonly "frond: declare params with Frond.Params((key) => ...)": true;
}

/**
 * Declares a node's first params: `params: Frond.Params((key) => ({ page: 1 }))`, which types
 * `key` from the node before TypeScript reads any body. `Frond.Params.keep`, in a hook's params
 * position, reads the node with the params it has, or its first params when nothing set them:
 * `useNode(Orders, { shopId }, Frond.Params.keep)`.
 */
export const Params = Object.assign(
  <K, P>(declare: (key: K) => P): DeclaredParams<K, P> =>
    declare as unknown as DeclaredParams<K, P>,
  { keep } as const
);
