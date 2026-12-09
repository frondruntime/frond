// The room directory, filtered by a `filter` param. A refresh with another filter fetches the rooms
// again into the same box, so the list a component shows changes in place, and the new filter and
// the new rooms land together. Each room's member count is the server's, so the app marks the
// directory stale when a join changes one, and the next read fetches the rooms again.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import type { RoomSummary } from "../protocol/chat";
import { Session, tokenOf } from "./session";
import { type ChatClient, Transport } from "./transport";

// The one fetch the acquire and the refresh share.
const fetchRooms = (client: ChatClient, session: Frond.ViewOf<typeof Session>, filter: string) =>
  client.Rooms({ token: tokenOf(session), filter });

export class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<RoomSummary>> }>(),
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      session: Frond.Dependency.on(Session),
    })),
    params: Frond.Params(() => ({ filter: "all" })),
    resultValidity: { policy: "manual" },
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport, session } = context.dependencies;
        const rooms = yield* fetchRooms(transport.result, session, context.params.filter);
        return { $rooms: Box.make(context.realm, rooms) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { transport, session } = context.dependencies;
        const rooms = yield* fetchRooms(transport.result, session, context.params.filter);
        // Held back until the refresh lands, then written with the new params.
        context.update((_read, write) => write(context.result.$rooms, rooms));
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
