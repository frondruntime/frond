// Printed by docs/public/work/recipes.md.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Feed } from "./recipes";

// #region leave
const FeedRows = () => {
  const rows = useValue(useNode(Feed).result.$rows);
  return (
    <ul>
      {rows.map((row) => (
        <li key={row}>{row}</li>
      ))}
    </ul>
  );
};

// The route does not read the node, so it is mounted while its rows still load.
const FeedRoute = () => {
  const handle = useHandle(Feed);
  const onScreen = useRef<typeof handle>(undefined);
  const [cleared, setCleared] = useState<typeof handle>();
  useEffect(() => {
    onScreen.current = handle;
    let entering = true;
    // Nothing reads until what an earlier visit left behind is gone.
    void Frond.runEffect(handle.evict).then(() => {
      // An eviction can answer after its effect was cleaned up, as a hidden `Activity` does.
      if (entering) {
        setCleared(handle);
      }
    });
    return () => {
      entering = false;
      onScreen.current = undefined;
      setCleared(undefined);
      // `StrictMode` runs the effect again at once, before this microtask.
      queueMicrotask(() => {
        if (onScreen.current !== handle) {
          void Frond.runEffect(handle.evict);
        }
      });
    };
  }, [handle]);
  return <Suspense fallback="Loading">{cleared === handle ? <FeedRows /> : "Loading"}</Suspense>;
};

// #endregion

export { FeedRoute };
