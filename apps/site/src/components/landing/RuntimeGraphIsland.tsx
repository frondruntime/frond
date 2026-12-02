import { useEffect, useMemo, useRef, useState } from "react";
import { type FrondLeaf, frondLayout, type Point, readsOf } from "./runtimeFrond";
import { type RuntimeNodeId, runtimeEdges, runtimeNodes } from "./runtimeGraphData";

const nodesById = new Map(runtimeNodes.map((node) => [node.id, node]));

export function RuntimeGraphIsland() {
  const [selectedNodeId, setSelectedNodeId] = useState<RuntimeNodeId>("profile");
  const { canvasRef, size } = useCanvasSize();
  const selectedPath = useMemo(() => tracePath(selectedNodeId), [selectedNodeId]);
  const layout = useMemo(() => frondLayout(size.width, size.height), [size]);

  return (
    <div className="runtime-flow-widget">
      <div className="runtime-flow-canvas" ref={canvasRef}>
        <RuntimeFrond layout={layout} size={size} selected={selectedNodeId} path={selectedPath} />
        <nav className="frond-picks" aria-label="Runtime nodes">
          {layout.leaves.map((leaf) => (
            <LeafPick
              key={leaf.id}
              leaf={leaf}
              height={size.height}
              width={size.width}
              lit={selectedPath.has(leaf.id)}
              selected={leaf.id === selectedNodeId}
              onSelect={setSelectedNodeId}
            />
          ))}
        </nav>
      </div>
    </div>
  );
}

// The selected node and every node it reads, directly or through another.
function tracePath(selectedNodeId: RuntimeNodeId): ReadonlySet<RuntimeNodeId> {
  const nodeIds = new Set<RuntimeNodeId>([selectedNodeId]);
  const queue: RuntimeNodeId[] = [selectedNodeId];
  for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
    for (const edge of runtimeEdges) {
      if (edge.target === target && !nodeIds.has(edge.source)) {
        nodeIds.add(edge.source);
        queue.push(edge.source);
      }
    }
  }
  return nodeIds;
}

type CanvasSize = { readonly width: number; readonly height: number };

// The server draws at a typical desktop size; the browser redraws at the canvas's own.
const serverSize: CanvasSize = { width: 900, height: 828 };

function useCanvasSize() {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<CanvasSize>(serverSize);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const measure = () => {
      const width = Math.round(canvas.clientWidth);
      const height = Math.round(canvas.clientHeight);
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height }
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  return { canvasRef, size };
}

const square = (className: string, [x, y]: Point, half: number) => (
  <rect className={className} x={x - half} y={y - half} width={half * 2} height={half * 2} />
);

const diamond = (className: string, [x, y]: Point, half: number, key: string) => (
  <path
    key={key}
    className={className}
    d={`M${x} ${y - half}L${x + half} ${y}L${x} ${y + half}L${x - half} ${y}Z`}
  />
);

const point = ([x, y]: Point): string => `${x} ${y}`;

// The drawing alone; the names over it are buttons, so the drawing is hidden from assistive tech.
function RuntimeFrond({
  layout,
  size,
  selected,
  path,
}: {
  readonly layout: ReturnType<typeof frondLayout>;
  readonly size: CanvasSize;
  readonly selected: RuntimeNodeId;
  readonly path: ReadonlySet<RuntimeNodeId>;
}) {
  const feet = layout.leaves.filter((leaf) => path.has(leaf.id)).map((leaf) => leaf.foot[1]);
  const selectedFoot = layout.leaves.find((leaf) => leaf.id === selected)?.foot[1];
  const litFrom = Math.max(...feet);
  const [stemX] = layout.tip;
  return (
    <svg
      className="runtime-frond"
      width={size.width}
      height={size.height}
      viewBox={`0 0 ${size.width} ${size.height}`}
      aria-hidden="true"
    >
      <path className="frond-stem" d={`M${point(layout.root)}V${layout.tip[1]}`} />
      {selectedFoot !== undefined && litFrom > selectedFoot ? (
        <path className="frond-stem is-lit" d={`M${stemX} ${litFrom}V${selectedFoot}`} />
      ) : null}
      {square("frond-root", layout.root, 4)}
      <text className="frond-reads" x={stemX + 12} y={layout.root[1] + 4}>
        runtime
      </text>
      {square("frond-tip", layout.tip, 5)}
      <text className="frond-tip-label" x={stemX + 14} y={layout.tip[1] + 4}>
        React<tspan className="frond-reads"> useNode(Chat)</tspan>
      </text>
      {layout.leaves.map((leaf) => (
        <RuntimeLeaf
          key={leaf.id}
          leaf={leaf}
          lit={path.has(leaf.id)}
          selected={leaf.id === selected}
        />
      ))}
    </svg>
  );
}

const leafClass = (base: string, lit: boolean, selected: boolean): string =>
  [base, lit ? "is-lit" : "", selected ? "is-selected" : ""].filter(Boolean).join(" ");

const readsTextOf = (id: RuntimeNodeId): string => {
  const reads = readsOf(id);
  return reads.length === 0 ? "reads nothing" : `reads ${reads.join(" · ")}`;
};

function RuntimeLeaf({
  leaf,
  lit,
  selected,
}: {
  readonly leaf: FrondLeaf;
  readonly lit: boolean;
  readonly selected: boolean;
}) {
  const transform = `rotate(${leaf.turn} ${point(leaf.text)})`;
  return (
    <g className={leafClass("frond-leaf", lit, selected)}>
      <path className="frond-branch" d={`M${point(leaf.foot)}L${point(leaf.end)}`} />
      {leaf.pads.map((pad) => diamond("frond-pad", pad.at, 3.5, pad.id))}
      {square("frond-node", leaf.end, 4.5)}
      <text
        className="frond-reads"
        x={leaf.text[0]}
        y={leaf.text[1]}
        dy={16}
        textAnchor={leaf.side === 1 ? "start" : "end"}
        transform={transform}
      >
        {readsTextOf(leaf.id)}
      </text>
    </g>
  );
}

// A node's name, set along its branch just above the line: a real button, turned with the branch
// about the end that meets the stem.
function LeafPick({
  leaf,
  width,
  height,
  lit,
  selected,
  onSelect,
}: {
  readonly leaf: FrondLeaf;
  readonly width: number;
  readonly height: number;
  readonly lit: boolean;
  readonly selected: boolean;
  readonly onSelect: (id: RuntimeNodeId) => void;
}) {
  const [x, y] = leaf.text;
  const label = nodesById.get(leaf.id)?.label ?? leaf.id;
  const placement =
    leaf.side === 1
      ? { left: x, bottom: height - y, transformOrigin: "left bottom" }
      : { right: width - x, bottom: height - y, transformOrigin: "right bottom" };
  return (
    <button
      type="button"
      className={leafClass("frond-pick", lit, selected)}
      aria-pressed={selected}
      aria-label={`${label}, ${readsTextOf(leaf.id)}`}
      style={{ ...placement, transform: `rotate(${leaf.turn}deg)` }}
      onClick={() => onSelect(leaf.id)}
    >
      {label}
    </button>
  );
}
