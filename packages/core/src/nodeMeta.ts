// A host's own bag on a node class: Frond stores it and answers it through `metaOf`, and reads
// nothing inside it, so it never reaches the runtime, its events, or its inspection.

/**
 * The type of every node's bag: empty until a host declares it with
 * `declare module "@frondruntime/core" { interface NodeMeta { ... } }`. An interface, because only
 * an interface merges with that declaration.
 */
export interface NodeMeta extends Record<never, never> {}

/**
 * The `meta` key a node's spec takes: refused until a host declares `NodeMeta`, since an empty
 * interface would take a bag nothing checks; optional while every declared field is; required
 * once one is.
 */
export type MetaField<Meta> = [keyof Meta] extends [never]
  ? { readonly meta?: never }
  : Record<never, never> extends Meta
    ? { readonly meta?: Meta }
    : { readonly meta: Meta };

// Each bag was typed as `NodeMeta` by the spec that declared it, which `metaOf` restores.
const metas = new WeakMap<object, object>();

/** Throws unless `meta` is absent or an object, a function included; keeps it for `metaOf`. */
export const keepMeta = (node: object, name: string, meta: unknown): void => {
  if (meta === undefined) {
    return;
  }
  // A function is an object too, and a callable bag can meet a host's declaration.
  if ((typeof meta !== "object" && typeof meta !== "function") || meta === null) {
    throw new TypeError(`frond: node ${name} declares a meta that is not an object`);
  }
  metas.set(node, meta);
};

/**
 * The bag a node class declared, or the bag of the class it extends; `undefined` when none
 * declared one.
 */
export const metaOf = (node: abstract new (...args: never) => unknown): NodeMeta | undefined => {
  let current: unknown = node;
  while (typeof current === "function") {
    const found = metas.get(current);
    if (found !== undefined) {
      return found as NodeMeta;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
};
