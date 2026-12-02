import { alongBranch, branchTurn } from "./runtimeFrond";

// The name starts this far out from the stem, above the branch, and the note under it; the pad
// that marks a read sits past the start of the name.
const textDistance = 12;
const padDistance = 26;

/**
 * One leaf of the small fronds beside the landing's points: a branch from the stem, the node at
 * its end, the node's name above the branch, and a note under it. A leaf that reads another node
 * carries a pad.
 */
export function BranchLeaf({
  stemX,
  side,
  footY,
  reach,
  name,
  note,
  hasPad,
  className,
}: {
  readonly stemX: number;
  readonly side: -1 | 1;
  readonly footY: number;
  readonly reach: number;
  readonly name: string;
  readonly note: string;
  readonly hasPad: boolean;
  readonly className: string;
}) {
  const [endX, endY] = alongBranch(stemX, side, footY, reach);
  const [textX, textY] = alongBranch(stemX, side, footY, textDistance);
  const [padX, padY] = alongBranch(stemX, side, footY, padDistance);
  const transform = `rotate(${branchTurn(side)} ${textX} ${textY})`;
  const anchor = side === 1 ? "start" : "end";
  return (
    <g className={`frond-leaf ${className}`}>
      <path className="frond-branch" d={`M${stemX} ${footY}L${endX} ${endY}`} />
      {hasPad ? (
        <path
          className="frond-pad"
          d={`M${padX} ${padY - 3.5}L${padX + 3.5} ${padY}L${padX} ${padY + 3.5}L${padX - 3.5} ${padY}Z`}
        />
      ) : null}
      <rect className="frond-node" x={endX - 4.5} y={endY - 4.5} width={9} height={9} />
      <text
        className="frond-name"
        x={textX}
        y={textY}
        dy={-7}
        textAnchor={anchor}
        transform={transform}
      >
        {name}
      </text>
      <text
        className="frond-reads"
        x={textX}
        y={textY}
        dy={15}
        textAnchor={anchor}
        transform={transform}
      >
        {note}
      </text>
    </g>
  );
}
