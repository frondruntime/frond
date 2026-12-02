import { useEffect, useState } from "react";

const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Replays a fixture's events one beat at a time. `shown` is how many have happened; `playTo`
 * moves it up to a count one event per `beatMillis`, or at once under reduced motion, and
 * `rewindTo` sets it back.
 */
export const useReplay = (
  initial: number,
  beatMillis: number
): {
  readonly shown: number;
  readonly playing: boolean;
  readonly playTo: (count: number) => void;
  readonly rewindTo: (count: number) => void;
} => {
  const [shown, setShown] = useState(initial);
  const [target, setTarget] = useState(initial);
  const playing = shown < target;

  useEffect(() => {
    if (shown >= target) return;
    const timer = window.setTimeout(() => setShown(shown + 1), beatMillis);
    return () => window.clearTimeout(timer);
  }, [shown, target, beatMillis]);

  return {
    shown,
    playing,
    playTo: (count) => {
      setTarget(count);
      setShown(prefersReducedMotion() ? count : shown + 1);
    },
    rewindTo: (count) => {
      setTarget(count);
      setShown(count);
    },
  };
};
