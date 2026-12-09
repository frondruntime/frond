// Mistakes around a body's own class and the declaration's key functions, each refused by the
// compiler. `selfErrors.test.ts` compiles this file and checks what each message prints; the
// package's typecheck leaves it out.
import type { Realm } from "@frondruntime/sorus-effect";
import { Context, Effect } from "effect";
import { Frond } from "../../src/index";

export class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ readonly title: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ title: context.key.roomId });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      first: Frond.Operation(
        function* (context) {
          return yield* Effect.succeed(context.self<Room>().label());
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      wrongMember: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().nope;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      otherShape: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Lobby>().seats;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      notANode: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<{ readonly realm: Realm }>().realm;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {
  label(): string {
    return this.result.title;
  }
}

class Lobby extends Frond.Node(
  {
    name: "Lobby",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
  }
) {
  readonly seats = 4;
}

// A bare dependencies function.
export class BareDependencies extends Frond.Node(
  {
    name: "BareDependencies",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
    dependencies: () => ({ lobby: Frond.Dependency.on(Lobby) }),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// A bare params function.
export class BareParams extends Frond.Node(
  {
    name: "BareParams",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
    params: () => ({ page: 1 }),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
    refresh: Frond.Refresh(
      function* () {
        yield* Effect.void;
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Database extends Context.Service<Database, { readonly query: Effect.Effect<number> }>()(
  "Database"
) {}

// Bodies of the wrong shape: refused where the class is first used.
class WrongBodies extends Frond.Node(
  {
    name: "WrongBodies",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
    operations: {
      needsService: Frond.Operation(
        function* () {
          const database = yield* Database;
          return yield* database.query;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

// A live body that can fail.
class FailingLive extends Frond.Node(
  {
    name: "FailingLive",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
    live: Frond.Live(function* () {
      yield* Effect.fail("lost");
    }),
  }
) {}

// Bodies made without their helpers.
export class BareBodies extends Frond.Node(
  {
    name: "BareBodies",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
    refresh: () => 42,
    live: () => Effect.fail("lost"),
    operations: {
      bare: Object.assign(() => 42, { admission: "queue" as const }),
    },
  }
) {}

declare const runtime: Frond.Runtime;
export const wrongOperation = runtime.handle(WrongBodies);
export const wrongLive = runtime.handle(FailingLive);
