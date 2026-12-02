import { useEffect, useState } from "react";
import ticker from "../../landing/fixtures/ticker.json";
import { BranchLeaf } from "./BranchLeaf";
import { EventLog, type LoggedEvent } from "./EventLog";
import { useReplay } from "./useReplay";

// One run of the `Ticker` sample on a test runtime (`landing/demoRuns.ts`): three symbols are
// read, the second is evicted, then read again. The site's fixture test holds the events to a
// fresh run. An evict makes a symbol's next instance a new one, so the leaves below pair each
// symbol with the instances the run made for it, in the order the run read them.
const events: ReadonlyArray<LoggedEvent> = [...ticker.open, ...ticker.evict, ...ticker.read];
const opened = ticker.open.length;
const evicted = opened + ticker.evict.length;

const beatMillis = 420;

// The prices the run's polls wrote once every ticker was live, one row per poll, replayed in a
// loop at the run's poll interval.
const prices: ReadonlyArray<Readonly<Record<string, number>>> = ticker.prices;
const { pollMillis } = ticker;
const logRows = 5;

type LeafState = "acquiring" | "live" | "evicted";

interface Leaf {
  readonly instance: number;
  readonly state: LeafState;
}

// The three tickers as a small frond, drawn like the sign-out run's and at its size, so the top
// leaf's node stays inside the canvas: one leaf per symbol. The second symbol's read after its
// evict made a new instance, the run's fourth.
const width = 300;
const height = 232;
const stemX = 150.5;
const reach = 104;

const evictedSymbol = "GLOBEX";

const leaves: ReadonlyArray<{
  readonly symbol: string;
  readonly instances: ReadonlyArray<number>;
  readonly side: -1 | 1;
  readonly footY: number;
}> = [
  { symbol: "ACME", instances: [1], side: -1, footY: 184.5 },
  { symbol: evictedSymbol, instances: [2, 4], side: 1, footY: 128.5 },
  { symbol: "INITECH", instances: [3], side: -1, footY: 72.5 },
];

const stateSetBy = (event: LoggedEvent): LeafState | undefined => {
  if (event._tag === "AcquireStarted") return "acquiring";
  if (event._tag === "LiveStarted") return "live";
  if (event._tag === "IncarnationEnded") return "evicted";
  return undefined;
};

// A symbol's leaf after the first `shown` events: the last of its instances with an event so far,
// and the state that instance's last event set.
const leafAfter = (instances: ReadonlyArray<number>, shown: number): Leaf =>
  events
    .slice(0, shown)
    .filter((event) => event.instance !== undefined && instances.includes(event.instance))
    .reduce(
      (leaf: Leaf, event) => ({
        instance: event.instance ?? leaf.instance,
        state: stateSetBy(event) ?? leaf.state,
      }),
      { instance: instances[0] ?? 0, state: "acquiring" }
    );

const stateClass: Readonly<Record<LeafState, string>> = {
  acquiring: "ticker-leaf",
  live: "is-active ticker-leaf",
  evicted: "is-evicted ticker-leaf",
};

const noteOf = (instance: number, state: LeafState, price: number | undefined): string => {
  if (state === "evicted") return `#${instance} evicted`;
  if (state === "live" && price !== undefined) return `#${instance} live ${price.toFixed(2)}`;
  return `#${instance} ${state}`;
};

const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Counts each leaf's polls, one every `pollMillis`, the leaves a third of an interval apart so
 * they read as three polls. Under reduced motion the count stays at 0: the first prices hold.
 */
const usePolls = (): ReadonlyArray<number> => {
  const [polls, setPolls] = useState<ReadonlyArray<number>>(() => leaves.map(() => 0));
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const stops = leaves.map((_, index) => {
      const poll = () =>
        setPolls((counts) => counts.map((count, at) => (at === index ? count + 1 : count)));
      let interval: ReturnType<typeof setInterval> | undefined;
      const start = setTimeout(
        () => {
          poll();
          interval = setInterval(poll, pollMillis);
        },
        (index * pollMillis) / leaves.length
      );
      return () => {
        clearTimeout(start);
        clearInterval(interval);
      };
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
  return polls;
};

export function LiveTickerIsland() {
  const { shown, playing, playTo, rewindTo } = useReplay(opened, beatMillis);
  const polls = usePolls();
  const step = shown < evicted ? "evict" : shown < events.length ? "read" : "reset";
  const press = () => {
    if (step === "evict") return playTo(evicted);
    if (step === "read") return playTo(events.length);
    return rewindTo(opened);
  };
  const label = {
    evict: `evict ${evictedSymbol}`,
    read: `read ${evictedSymbol}`,
    reset: "reset",
  };

  return (
    <div className="frond-widget">
      <div className="frond-stage">
        <div
          className="frond-canvas"
          role="img"
          aria-label="Three tickers on one stem, each with its live poll"
        >
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <path className="frond-stem" d={`M${stemX} ${height - 16.5}V24.5`} />
            <rect className="frond-root" x={stemX - 4} y={height - 20.5} width={8} height={8} />
            {leaves.map((leaf, index) => {
              const { instance, state } = leafAfter(leaf.instances, shown);
              const poll = polls[index] ?? 0;
              const price = prices[poll % prices.length]?.[leaf.symbol];
              return (
                <BranchLeaf
                  key={leaf.symbol}
                  stemX={stemX}
                  side={leaf.side}
                  footY={leaf.footY}
                  reach={reach}
                  name={leaf.symbol}
                  note={noteOf(instance, state, price)}
                  hasPad={false}
                  // The class alternates on each poll, so the node's flash plays again.
                  className={`${stateClass[state]} is-poll-${poll % 2}`}
                />
              );
            })}
          </svg>
        </div>
        <EventLog events={events} shown={shown} rows={logRows} idle="no events yet" />
      </div>
      <button
        type="button"
        className={`frond-trigger ${step === "reset" ? "frond-trigger-reset" : ""}`}
        disabled={playing}
        onClick={press}
      >
        {playing ? "running…" : label[step]}
      </button>
    </div>
  );
}
