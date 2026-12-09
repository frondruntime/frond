// Printed by docs/public/work/validity.md.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Transport } from "./cleanup";

// #region directory
class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<readonly string[]> }>(),
    resultValidity: { policy: "manual" },
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport } = context.dependencies;
        return yield* Effect.succeed({ $rooms: Box.make(context.realm, transport.result.rooms()) });
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { transport } = context.dependencies;
        context.update((_read, write) => {
          write(context.result.$rooms, transport.result.rooms());
        });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

// #endregion

export { Directory };
