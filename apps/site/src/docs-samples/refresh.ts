// Printed by docs/public/nodes/refresh.md.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";

const search = (
  filter: string
): Effect.Effect<ReadonlyArray<string>, "filter must not be empty"> =>
  filter === ""
    ? Effect.fail("filter must not be empty" as const)
    : Effect.succeed(
        ["lobby", "garden", "library"].filter((room) => filter === "all" || room.includes(filter))
      );

// #region directory
class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<string>> }>(),
    params: Frond.Params(() => ({ filter: "all" })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const rooms = yield* search(context.params.filter);
        return { $rooms: Box.make(context.realm, rooms) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const rooms = yield* search(context.params.filter);
        // Lands with the new params, into the box the acquire made.
        context.update((_read, write) => write(context.result.$rooms, rooms));
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

// #endregion

export { Directory };
