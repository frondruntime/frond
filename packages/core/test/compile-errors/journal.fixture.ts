// What the compiler refuses in an operation body under the journal.
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Context, Effect } from "effect";

class Database extends Context.Service<Database, { readonly ping: Effect.Effect<void> }>()(
  "Database"
) {}

import { Frond } from "../../src/index";

const realm = Realm.make();

export class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $name: Box<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ $name: Box.make(realm, "") });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      // A write with no stage around it.
      bare: Frond.Operation(
        function* (ctx, name: string) {
          yield* Frond.Journal.update(stage, (_read, write) => write(ctx.result.$name, name));
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      // The old way.
      old: Frond.Operation(
        function* (ctx, name: string) {
          ctx.update((_read, write) => write(ctx.result.$name, name));
          yield* ctx.validity.invalidate;
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      // A stage handed out of its section, to write after it closed: it compiles, and the runtime
      // refuses the write.
      leaked: Frond.Operation(
        function* (ctx, name: string) {
          const later = yield* Frond.Journal.stage((stage) =>
            Effect.succeed(
              Frond.Journal.update(stage, (_read, write) => write(ctx.result.$name, name))
            )
          );
          yield* later;
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      // A body that needs a service Frond does not provide.
      needsService: Frond.Operation(
        function* () {
          yield* Effect.service(Database);
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

// A stage outside any operation.
export const outside: Effect.Effect<void> = Frond.Journal.stage(() => Effect.void);

// Using the class is where Frond checks each body's requirements.
declare const runtime: Frond.Runtime;
export const profile = runtime.handle(Profile);
