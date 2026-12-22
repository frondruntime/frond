// Printed by docs/public/work/recipes.md.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { useEffect } from "react";
import { Feed } from "./recipes";

// #region leave
const FeedScreen = () => {
  const handle = useHandle(Feed);
  // Leaving the screen ends the node, so the next visit loads it again.
  useEffect(
    () => () => {
      void Frond.runEffect(handle.evict);
    },
    [handle]
  );
  const rows = useValue(useNode(Feed).result.$rows);
  return (
    <ul>
      {rows.map((row) => (
        <li key={row}>{row}</li>
      ))}
    </ul>
  );
};

// #endregion

export { FeedScreen };
