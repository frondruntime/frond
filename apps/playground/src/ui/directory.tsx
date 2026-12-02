// The room list and its filter. Typing a filter refreshes the directory with new params: the list
// keeps showing the rooms it has until the new ones land, and a failed refresh keeps them too.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Directory } from "../app/directory";

export function RoomList({
  selected,
  onSelect,
}: {
  readonly selected: string | undefined;
  readonly onSelect: (roomId: string) => void;
}) {
  // Keep the params the directory holds: the filter changes only through a refresh.
  const directory = useNode(Directory, Frond.Key.none, Frond.Params.keep);
  const handle = useHandle(Directory);
  const rooms = useValue(directory.result.$rooms);
  const params = useValue(handle.params);
  const refreshState = useValue(handle.refreshState);
  const busy = useValue(handle.busy);
  return (
    <nav className="rooms">
      <input
        placeholder="Filter rooms"
        defaultValue={params.filter === "all" ? "" : params.filter}
        onChange={(event) =>
          // `latest`: each keystroke supersedes the refresh before it.
          void Frond.runEffect(handle.refresh({ filter: event.target.value || "all" }))
        }
      />
      <p className="status">
        {busy ? "Loading…" : `${rooms.length} rooms for “${params.filter}”`}
        {refreshState._tag === "Failed"
          ? " · the last filter failed, showing the one before"
          : null}
      </p>
      <ul>
        {rooms.map((room) => (
          <li key={room.roomId}>
            <button
              type="button"
              className={room.roomId === selected ? "selected" : undefined}
              onClick={() => onSelect(room.roomId)}
            >
              {room.title} <span className="muted">{room.members}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
