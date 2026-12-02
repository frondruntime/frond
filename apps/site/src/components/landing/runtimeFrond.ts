// The hero's runtime, drawn as a frond in the brand mark's circuit style, as Sorus's hero draws its
// realm. The stem is the runtime: its foot is the root it acquires from, and its tip is React,
// which reads the last node. Each node is a leaf, and the leaves climb the stem in the order the
// runtime can acquire them, so every node grows above the nodes it reads. A leaf carries one pad
// per dependency, where it reads from the stem. Leaves alternate sides up the stem like a fern's
// and taper toward the tip.
//
// The drawing is in pixels of the canvas, so every line stays 1px and text keeps its size at any
// width. Centers sit on half pixels, so a 1px line covers one pixel row instead of two.
import { type RuntimeNodeId, runtimeEdges } from "./runtimeGraphData";

/** The leaves from the foot of the stem up: each node above every node it reads. */
export const frondOrder: ReadonlyArray<RuntimeNodeId> = [
  "session",
  "ticker",
  "transport",
  "profile",
  "directory",
  "room",
  "chat",
];

// A branch rises from the stem like a leaf of the brand mark: 5 up for every 8 out, about 32°.
const branchRise = 0.625;
// Each leaf is this share of the lowest one's length shorter than the leaf below.
const taper = 0.05;
const tipY = 36;
// Between the tip and the foot of the highest leaf.
const tipGap = 72;
const rootGap = 52;
const bottom = 44;
// The name starts this far out from the stem; the pads start past it.
const textDistance = 14;
const padStart = 24;
const padStep = 16;

const center = (value: number): number => Math.round(value) + 0.5;

/** A node's direct dependencies, in the order its source declares them. */
export const readsOf = (id: RuntimeNodeId): ReadonlyArray<RuntimeNodeId> =>
  runtimeEdges.filter((edge) => edge.target === id).map((edge) => edge.source);

export type Point = readonly [number, number];

/** The point `distance` out along a branch that leaves the stem at `stemX`, `footY` on `side`. */
export const alongBranch = (
  stemX: number,
  side: -1 | 1,
  footY: number,
  distance: number
): Point => [stemX + side * distance, footY - branchRise * distance];

/** The turn, in degrees, that sets text along a branch on `side`. */
export const branchTurn = (side: -1 | 1): number => (side * -Math.atan(branchRise) * 180) / Math.PI;

export interface FrondLeaf {
  readonly id: RuntimeNodeId;
  readonly side: -1 | 1;
  /** Where the branch leaves the stem. */
  readonly foot: Point;
  readonly end: Point;
  /** One pad per dependency, along the branch from the stem out. */
  readonly pads: ReadonlyArray<{ readonly id: RuntimeNodeId; readonly at: Point }>;
  /** Where the text along the branch is anchored, and its turn in degrees. */
  readonly text: Point;
  readonly turn: number;
}

export interface FrondLayout {
  readonly stemX: number;
  readonly tip: Point;
  readonly root: Point;
  readonly leaves: ReadonlyArray<FrondLeaf>;
}

/** The frond for a canvas `width` by `height` pixels. */
export const frondLayout = (width: number, height: number): FrondLayout => {
  const stemX = center(width * 0.58);
  const rootY = height - bottom;
  const lowestFoot = rootY - rootGap;
  const highestFoot = tipY + tipGap;
  const step = (lowestFoot - highestFoot) / (frondOrder.length - 1);
  const reach = Math.min(width * 0.36, 290);
  const leaves = frondOrder.map((id, index): FrondLeaf => {
    const side = index % 2 === 0 ? -1 : 1;
    const footY = center(lowestFoot - index * step);
    const length = reach * (1 - index * taper);
    const at = (distance: number): Point => alongBranch(stemX, side, footY, distance);
    return {
      id,
      side,
      foot: [stemX, footY],
      end: at(length),
      pads: readsOf(id).map((read, padIndex) => ({
        id: read,
        at: at(padStart + padIndex * padStep),
      })),
      text: at(textDistance),
      turn: branchTurn(side),
    };
  });
  return { stemX, tip: [stemX, center(tipY)], root: [stemX, center(rootY)], leaves };
};
