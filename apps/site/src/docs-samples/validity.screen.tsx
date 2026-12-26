// Printed by docs/public/work/validity.md.
import { Frond } from "@frondruntime/core";
import { useNode, useRuntime } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { Directory } from "./validity";

// #region showAgain
// Marks the list stale, then reads it. A watched list starts its refresh at the mark; for one
// nobody watches, the read starts it. Either way the held rooms stay on screen until it lands.
export const showAgain = (runtime: Frond.Runtime) => {
  const directory = runtime.handle(Directory);
  return directory.validity.invalidate.pipe(Effect.andThen(directory.read), Effect.asVoid);
};

// A pull waits for the fetch it asked for, so its spinner stops once the rooms land.
export const pull = (runtime: Frond.Runtime) => runtime.handle(Directory).refresh();

export function RoomList() {
  const runtime = useRuntime();
  const rooms = useValue(useNode(Directory).result.$rooms);
  const [pulling, setPulling] = useState(false);
  useEffect(() => {
    // The effect only listens. The work runs from the event, once each time the page shows.
    const onVisible = () => {
      if (document.visibilityState === "visible") void Frond.runEffect(showAgain(runtime));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [runtime]);
  const onPull = async () => {
    setPulling(true);
    await Frond.runEffect(pull(runtime));
    setPulling(false);
  };
  return (
    <>
      <button type="button" onClick={onPull} disabled={pulling}>
        Refresh
      </button>
      <ul>
        {rooms.map((room) => (
          <li key={room}>{room}</li>
        ))}
      </ul>
    </>
  );
}
// #endregion
