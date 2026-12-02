// A node's params are the inputs of its fetch that are not part of its identity: a page, a filter,
// a sort. A node declares its first params as `params: (key) => ({ page: 1 })`, read once per
// instance from its key, and its refresh is the one way to change them: `refresh({ page: 2 })` aims
// at the whole params it is handed, never a patch of them. Params are plain data, compared by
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
 * What a hook takes in the params' place: `useNode(Orders, { shopId }, Frond.Params.keep)` reads
 * the node with the params it has, or its first params when nothing set them.
 */
export const Params = { keep } as const;
