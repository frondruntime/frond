// Three dependency mistakes, each refused by the compiler. `dependencyErrors.test.ts` compiles
// this file and checks what each message prints; the package's typecheck leaves it out.
import { Effect } from "effect";
import { Frond } from "../../src/index";

class Transport extends Frond.Node(
  { name: "Transport", key: Frond.Key.singleton(), result: Frond.Result.type<{ url: string }>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ url: "ws://chat" });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ title: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ title: context.key.roomId });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// A name the node does not declare.
export class Undeclared extends Frond.Node(
  {
    name: "Undeclared",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({
      room: Frond.Dependency.on(Room, { roomId: "general" }),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed(context.dependencies.other.result.title);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// A misspelled name beside the declared ones.
export class Misspelled extends Frond.Node(
  {
    name: "Misspelled",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      room: Frond.Dependency.on(Room, { roomId: "general" }),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed(context.dependencies.rooms.result.title);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// A class named without `Dependency.on`.
export class Bare extends Frond.Node(
  {
    name: "Bare",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({ transport: Transport })),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("");
      },
      { timeout: "unbounded" }
    ),
  }
) {}
