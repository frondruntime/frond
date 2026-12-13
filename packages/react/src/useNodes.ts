// Several nodes' values in one render, read side by side. The render finds every node's state
// before it waits on any, so each `Idle` node's read starts in the same render and the nodes
// acquire at once, not one after another; it then waits on all their reads together. The nodes
// come as a map, whose names stay the same, in the same order, on every render, since a value is
// known by its name, or as a list, which may change between renders, its values in its order.
import type { Frond } from "@frondruntime/core";
import { use, useState } from "react";
import type { ExactNodeArguments } from "./params";
import { answeredReadOf, joinedReadsOf, type ReadAnswer } from "./reads";
import { type ErasedEntry, useWatchedNodes } from "./useWatchedNode";
import { type Found, findValue, waitValue } from "./value";

/**
 * An entry of `useNodes` checked against its node: the node class, then the arguments `useNode`
 * takes after it.
 */
export type NodeEntry<Entry> = Entry extends readonly [
  Frond.NodeClass<infer A, infer E, infer Ops, infer K, infer P, infer R>,
  ...infer Given,
]
  ? readonly [
      Frond.NodeClass<A, E, Ops, K, P, R>,
      ...ExactNodeArguments<
        K,
        P,
        R,
        Given extends readonly [infer G, ...ReadonlyArray<unknown>] ? G : K
      >,
    ]
  : never;

/** A map or a list of entries, each checked against its node. */
export type NodeEntries<Nodes> = { readonly [Name in keyof Nodes]: NodeEntry<Nodes[Name]> };

/**
 * The values `useNodes` answers: each entry's node's value, under the entry's name in a map, at the
 * entry's place in a list.
 */
export type NodeValues<Nodes> = {
  readonly [Name in keyof Nodes]: Nodes[Name] extends readonly [
    new () => infer I,
    ...ReadonlyArray<unknown>,
  ]
    ? I
    : never;
};

/** Entries whose node classes are erased: a map of them, or a list. */
export type ErasedEntries = Readonly<Record<string, ErasedEntry>> | ReadonlyArray<ErasedEntry>;

/** What finding one entry did: found its value or its read, or threw for the boundary. */
type Attempt =
  | { readonly _tag: "Found"; readonly found: Found<unknown> }
  | { readonly _tag: "Threw"; readonly thrown: unknown };

/** What must stay the same between renders: a map's names, in their order, or that it is a list. */
const shapeOf = (nodes: ErasedEntries): string =>
  Array.isArray(nodes) ? "a list" : JSON.stringify(Object.keys(nodes));

/** `useNodes` over entries whose node classes are erased, for `Preload`. */
export const useNodeList = (nodes: ErasedEntries): unknown => {
  const [shape] = useState(() => shapeOf(nodes));
  if (shapeOf(nodes) !== shape) {
    throw new TypeError(
      `useNodes takes a map with the same names, in the same order, or a list, on every render: it took ${shape}, then ${shapeOf(nodes)}`
    );
  }
  const entries: ReadonlyArray<readonly [string, ErasedEntry]> = Array.isArray(nodes)
    ? nodes.map((entry, index) => [String(index), entry])
    : Object.entries(nodes);
  const { nodes: watched, refreshDefect } = useWatchedNodes(entries.map(([, entry]) => entry));
  if (refreshDefect !== undefined) {
    throw refreshDefect.defect;
  }
  // Every entry is found before anything is thrown, so a failed entry cannot keep a later one's
  // read from starting. Then the first failure in the order of the entries is thrown, before the
  // render waits on any read, so a failed node reaches the boundary while another still acquires.
  const attempts = watched.map((node): Attempt => {
    try {
      return { _tag: "Found", found: findValue(node) };
    } catch (thrown) {
      return { _tag: "Threw", thrown };
    }
  });
  const found = attempts.map((attempt) => {
    if (attempt._tag === "Threw") {
      throw attempt.thrown;
    }
    return attempt.found;
  });
  // The render waits on every read at once, so reads that answer one by one wake it once, after the
  // last. The reads of the nodes already `Ready` are among them, answered, so the render waits on
  // the same promise when React replays it after the reads answered.
  const reads = found.flatMap((node): ReadonlyArray<Promise<ReadAnswer>> => {
    const read = node._tag === "Waiting" ? node.read : answeredReadOf(node.watched);
    return read === undefined ? [] : [read];
  });
  if (reads.length > 0) {
    use(joinedReadsOf(reads));
  }
  const values = found.map((node) => waitValue(node));
  return Array.isArray(nodes)
    ? values
    : Object.fromEntries(entries.map(([name], index) => [name, values[index]]));
};

/**
 * The values of several nodes in the nearest `FrondProvider`'s runtime, from entries that are each
 * a node class followed by the arguments `useNode` takes after it. A map answers a map:
 * `useNodes({ orders: [Orders, { shopId }, { page }], settings: [Settings] })` answers
 * `{ orders, settings }`. A list answers a list, in its order:
 * `useNodes(shops.map((shopId) => [Orders, { shopId }, Frond.Params.keep] as const))`, for a parent
 * that reads the nodes of its rows, which starts every row's acquire in its own render where rows
 * under one Suspense boundary would each start theirs only once the row before it answered. Starts
 * every `Idle` node's acquire in the same render, suspends until every node is `Ready`, and renders
 * again on every commit of any of them; each node's params refresh it as in `useNode`, apart from
 * the others. Throws as `useNode` throws, the first failure in the order of the entries, at once
 * even while an earlier node still acquires, and a `TypeError` when a map's names or their order
 * change between renders, or a map turns into a list or back.
 */
export const useNodes = <const Nodes extends NodeEntries<Nodes>>(nodes: Nodes): NodeValues<Nodes> =>
  // Each value is the one its entry's node answers, which the erased list cannot carry by name.
  useNodeList(nodes as ErasedEntries) as NodeValues<Nodes>;
