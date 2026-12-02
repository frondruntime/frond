// Printed by docs/public/nodes/refresh.md.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Directory } from "./refresh";

// #region screen
// The filter lives in the node's params, so every screen that reads `Directory` shares one. The
// field starts from the landed params; each change aims a refresh at new ones, and the latest wins.
export function DirectoryScreen() {
  const directory = useNode(Directory, Frond.Key.none, Frond.Params.keep);
  const handle = useHandle(Directory);
  const rooms = useValue(directory.result.$rooms);
  const params = useValue(handle.params);
  const refreshing = useValue(handle.refreshState);
  return (
    <section>
      <input
        aria-label="Filter rooms"
        defaultValue={params.filter}
        onChange={(event) => void Frond.runEffect(handle.refresh({ filter: event.target.value }))}
      />
      {refreshing._tag === "Failed" ? <p>Could not filter the rooms</p> : null}
      <ul>
        {rooms.map((room) => (
          <li key={room}>{room}</li>
        ))}
      </ul>
    </section>
  );
}
// #endregion
