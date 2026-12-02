import type { ReactNode } from "react";
import signOut from "../../landing/fixtures/signOut.json";
import { BranchLeaf } from "./BranchLeaf";
import { EventLog, type LoggedEvent } from "./EventLog";
import { useReplay } from "./useReplay";

type SignOutNodeId = "Session" | "Transport" | "Directory";
type NodeState = "ready" | "calling" | "evicted";

// The events of one run of the sample's `SignOut` workflow, as a test runtime emitted them
// (`landing/demoRuns.ts`); the site's fixture test holds them to a fresh run.
const events: ReadonlyArray<LoggedEvent> = signOut.events;

const beatMillis = 380;

// What an event does to its node's leaf: a call in flight lights it, an ended incarnation dims it.
const stateSetBy = (event: LoggedEvent): NodeState | undefined => {
  if (event._tag === "CallStarted") return "calling";
  if (event._tag === "CallEnded") return "ready";
  if (event._tag === "IncarnationEnded") return "evicted";
  return undefined;
};

// A node's state after the first `shown` events: the state its last event set, or ready.
const stateAfter = (id: SignOutNodeId, shown: number): NodeState =>
  events
    .slice(0, shown)
    .filter((event) => event.node === id)
    .reduce((state: NodeState, event) => stateSetBy(event) ?? state, "ready");

// The three nodes as a small frond, drawn like the hero's: each node grows above the node it reads.
const width = 300;
const height = 232;
const stemX = 150.5;
const reach = 104;

const leaves: ReadonlyArray<{
  readonly id: SignOutNodeId;
  readonly reads: SignOutNodeId | undefined;
  readonly side: -1 | 1;
  readonly footY: number;
}> = [
  { id: "Session", reads: undefined, side: -1, footY: 184.5 },
  { id: "Transport", reads: "Session", side: 1, footY: 128.5 },
  { id: "Directory", reads: "Transport", side: -1, footY: 72.5 },
];

/**
 * The sign-out demo: the workflow's code (`children`, highlighted at build time), the three nodes,
 * and the run's events. The log keeps one row per event, so the whole run fits and the log is the
 * same height before, during, and after it.
 */
export function SignOutGraphIsland({ children }: { readonly children?: ReactNode }) {
  const { shown, playing, playTo, rewindTo } = useReplay(0, beatMillis);
  const finished = shown === events.length;

  return (
    <div className="frond-widget signout-demo">
      <div className="signout-grid">
        <div className="signout-code">{children}</div>
        <div
          className="frond-canvas"
          role="img"
          aria-label="The session at the foot, the transport that reads it, and the directory that reads the transport"
        >
          <SignOutFrond shown={shown} />
        </div>
        <EventLog
          events={events}
          shown={shown}
          rows={events.length}
          idle="run SignOut to see its events"
        />
      </div>
      <button
        type="button"
        className={`frond-trigger ${finished ? "frond-trigger-reset" : ""}`}
        disabled={playing}
        onClick={() => (finished ? rewindTo(0) : playTo(events.length))}
      >
        {finished ? "reset" : playing ? "running…" : "run SignOut"}
      </button>
    </div>
  );
}

// A call in flight lights its leaf; an evicted leaf dims.
const stateClass: Readonly<Record<NodeState, string>> = {
  ready: "",
  calling: "is-active",
  evicted: "is-evicted",
};

const noteOf = (state: NodeState, reads: SignOutNodeId | undefined): string => {
  if (state === "evicted") return "evicted";
  return reads === undefined ? "reads nothing" : `reads ${reads.toLowerCase()}`;
};

function SignOutFrond({ shown }: { readonly shown: number }) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path className="frond-stem" d={`M${stemX} ${height - 16.5}V24.5`} />
      <rect className="frond-root" x={stemX - 4} y={height - 20.5} width={8} height={8} />
      {leaves.map((leaf) => {
        const state = stateAfter(leaf.id, shown);
        return (
          <BranchLeaf
            key={leaf.id}
            stemX={stemX}
            side={leaf.side}
            footY={leaf.footY}
            reach={reach}
            name={leaf.id.toLowerCase()}
            note={noteOf(state, leaf.reads)}
            hasPad={leaf.reads !== undefined}
            className={stateClass[state]}
          />
        );
      })}
    </svg>
  );
}
