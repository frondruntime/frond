import { useEffect, useRef, useState } from "react";

/**
 * A stretch of one caller's lane: the call it ran, the wait before its turn, or the call in flight
 * it joined. Times are milliseconds on the run's test clock, from the run's first event.
 */
export interface Segment {
  readonly kind: "run" | "wait" | "joined";
  readonly from: number;
  readonly to: number;
}

/** One caller: what its call did over time, and the answer it got at the end. */
export interface Lane {
  readonly label: string;
  readonly segments: ReadonlyArray<Segment>;
  /** A call refused when it was made: a mark at that time, and no segment. */
  readonly refusedAt?: number;
  readonly answer: string;
  readonly failed?: boolean;
}

const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** When a lane is done: its last segment's end, or the time its call was refused. */
export const laneEnd = (lane: Lane): number =>
  Math.max(lane.refusedAt ?? 0, ...lane.segments.map((segment) => segment.to));

/**
 * Moves a playhead from 0 to `end` on the run's clock, `slowdown` real milliseconds per clock
 * millisecond, or at once under reduced motion. `time` is undefined before the first run.
 */
export const usePlayhead = (
  slowdown: number
): {
  readonly time: number | undefined;
  readonly playing: boolean;
  readonly play: (end: number) => void;
  readonly reset: () => void;
} => {
  const [time, setTime] = useState<number | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return {
    time,
    playing,
    play: (end) => {
      cancelAnimationFrame(frame.current);
      if (prefersReducedMotion()) {
        setTime(end);
        return;
      }
      const started = performance.now();
      setPlaying(true);
      const step = (now: number) => {
        const next = Math.min(end, (now - started) / slowdown);
        setTime(next);
        if (next < end) {
          frame.current = requestAnimationFrame(step);
        } else {
          setPlaying(false);
        }
      };
      frame.current = requestAnimationFrame(step);
    },
    reset: () => {
      cancelAnimationFrame(frame.current);
      setPlaying(false);
      setTime(undefined);
    },
  };
};

const percent = (value: number, scale: number): string => `${(value / scale) * 100}%`;

/**
 * Callers as lanes on one time axis, with a playhead. Before a run the lanes show where each
 * segment will be, dimmed; as the playhead passes, each segment fills and its answer appears.
 */
export function CallTimeline({
  lanes,
  scale,
  ticks,
  time,
}: {
  readonly lanes: ReadonlyArray<Lane>;
  /** The axis's length in clock milliseconds. */
  readonly scale: number;
  readonly ticks: ReadonlyArray<number>;
  readonly time: number | undefined;
}) {
  const now = time ?? -1;
  return (
    <div className="call-timeline">
      {lanes.map((lane) => {
        const done = now >= laneEnd(lane);
        return (
          <div key={lane.label} className={`call-lane ${lane.failed === true ? "is-failed" : ""}`}>
            <span className="call-lane-label">{lane.label}</span>
            <div className="call-track">
              {lane.segments.map((segment) => {
                const fill = Math.min(
                  1,
                  Math.max(0, (now - segment.from) / (segment.to - segment.from))
                );
                return (
                  <span
                    key={`${segment.kind}-${segment.from}`}
                    className={`call-segment is-${segment.kind}`}
                    style={{
                      left: percent(segment.from, scale),
                      width: percent(segment.to - segment.from, scale),
                    }}
                  >
                    <span className="call-segment-fill" style={{ width: `${fill * 100}%` }} />
                    {fill === 1 && segment.kind !== "wait" ? (
                      <span className="call-segment-time">{segment.to - segment.from} ms</span>
                    ) : null}
                  </span>
                );
              })}
              {lane.refusedAt === undefined ? null : (
                <span
                  className={`call-refused ${now >= lane.refusedAt ? "is-shown" : ""}`}
                  style={{ left: percent(lane.refusedAt, scale) }}
                  aria-hidden="true"
                >
                  ×
                </span>
              )}
              {time === undefined ? null : (
                <span className="call-playhead" style={{ left: percent(now, scale) }} />
              )}
            </div>
            <span className={`call-answer ${lane.failed === true ? "is-failed" : ""}`}>
              {done ? lane.answer : "…"}
            </span>
          </div>
        );
      })}
      <div className="call-axis" aria-hidden="true">
        <span />
        <div className="call-axis-track">
          {ticks.map((tick) => (
            <span key={tick} className="call-tick" style={{ left: percent(tick, scale) }}>
              {tick} ms
            </span>
          ))}
        </div>
        <span />
      </div>
    </div>
  );
}
