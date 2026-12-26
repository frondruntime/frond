// `context.self<Room>()` in operation, refresh and live bodies: the instance, typed as its class.
// Each operation below answers a member of the class in a body that is not the first to touch the
// class, the shapes in which a member read once made the class depend on itself; each output is
// held exact. Other mistakes are refused in `compile-errors/self.fixture.ts`.
import { describe, expect, test } from "bun:test";
import { type Box, Box as Boxes, Computed } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../../src/index";
import { host, run } from "./runtimeTestFixtures";

/** True when `X` and `Y` are the same type, false otherwise. */
type Same<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

const holds = <_ extends true>(): true => true;

const seen: Array<{ readonly body: string; readonly instance: unknown }> = [];

class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<{ $draft: Box<string> }>(),
    params: Frond.Params((key) => ({ page: key.roomId.length })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $draft: Boxes.make(context.realm, "") });
      },
      { timeout: "unbounded" }
    ),
    // The refresh and the live body come first, so each operation is a later body.
    refresh: Frond.Refresh(
      function* (context) {
        const self = context.self<Room>();
        seen.push({ body: "refresh", instance: self });
        context.update((_read, write) => write(context.result.$draft, self.label()));
        yield* Effect.void;
      },
      { timeout: "unbounded" }
    ),
    live: Frond.Live(function* (context) {
      seen.push({ body: "live", instance: context.self<Room>() });
      yield* Effect.void;
    }),
    operations: {
      field: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().count;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      fieldArithmetic: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().count + 1;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      annotatedField: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().typed;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      computedField: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().$size;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      resultBox: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().result.$draft;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      key: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().key.roomId;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      theNode: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>();
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      wrapper: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return { node: context.self<Room>() };
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      methodReference: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().label;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      localThenReturn: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          const count = context.self<Room>().count;
          return count * 2;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      nodeLocal: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          const node = context.self<Room>();
          return node.count;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      destructure: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          const { count, typed } = context.self<Room>();
          return count + typed;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      updateThenField: Frond.Operation(
        function* (context) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Effect.void;
              yield* Frond.Journal.update(stage, (_read, write) =>
                write(context.result.$draft, "x")
              );
              return context.self<Room>().count;
            })
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      yieldThenField: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().count;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      templateAndObject: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return { text: `${context.self<Room>().count}`, n: context.self<Room>().count };
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      methodCall: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Room>().label().length + context.self<Room>().size();
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {
  readonly count = 3;
  readonly typed: number = 3;
  readonly $size = Computed.make(this.realm, (read) => read(this.result.$draft).length);
  label(): string {
    return `room ${this.key.roomId}`;
  }
  size(): number {
    return this.count;
  }
}

// An antipattern, kept only so the types never break on it: a class member that answers an Effect
// or a promise runs outside the runtime when a consumer calls it, with no lane, timeout, scope or
// report. Effects belong in the node's bodies; no sample or doc shows such a member.
class Discouraged extends Frond.Node(
  {
    name: "Discouraged",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(2);
      },
      { timeout: "unbounded" }
    ),
    operations: {
      first: Frond.Operation(
        function* (context) {
          yield* Effect.void;
          return context.self<Discouraged>().result;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      effectMember: Frond.Operation(
        function* (context) {
          return yield* context.self<Discouraged>().doubled();
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      promiseMember: Frond.Operation(
        function* (context) {
          const self = context.self<Discouraged>();
          return yield* Effect.promise(() => self.tripled());
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {
  doubled(): Effect.Effect<number> {
    return Effect.succeed(this.result * 2);
  }
  tripled(): Promise<number> {
    return Promise.resolve(this.result * 3);
  }
}

describe("context.self", () => {
  test("answers a member of the class with its own type, in any body", () => {
    holds<Same<Frond.OperationOutput<typeof Room, "field">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "fieldArithmetic">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "annotatedField">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "computedField">, Computed<number>>>();
    holds<Same<Frond.OperationOutput<typeof Room, "resultBox">, Box<string>>>();
    holds<Same<Frond.OperationOutput<typeof Room, "key">, string>>();
    holds<Same<Frond.OperationOutput<typeof Room, "theNode">, Room>>();
    holds<Same<Frond.OperationOutput<typeof Room, "wrapper">, { node: Room }>>();
    holds<Same<Frond.OperationOutput<typeof Room, "methodReference">, () => string>>();
    holds<Same<Frond.OperationOutput<typeof Room, "localThenReturn">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "nodeLocal">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "destructure">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "updateThenField">, number>>();
    holds<Same<Frond.OperationOutput<typeof Room, "yieldThenField">, number>>();
    holds<
      Same<Frond.OperationOutput<typeof Room, "templateAndObject">, { text: string; n: number }>
    >();
    holds<Same<Frond.OperationOutput<typeof Room, "methodCall">, number>>();
    holds<Same<Frond.OperationOutput<typeof Discouraged, "effectMember">, number>>();
    holds<Same<Frond.OperationOutput<typeof Discouraged, "promiseMember">, number>>();
  });

  test("is the incarnation's instance in operation, refresh and live bodies", async () => {
    seen.length = 0;
    const { runtime, failures } = host();
    const handle = runtime.handle(Room, { roomId: "a" });
    const room = await run(handle.read);
    expect(await run(handle.operations.theNode())).toBe(room);
    expect(await run(handle.operations.wrapper())).toEqual({ node: room });
    expect(await run(handle.operations.methodCall())).toBe("room a".length + 3);
    await run(handle.refresh());
    for (let turn = 0; turn < 10; turn += 1) {
      await run(Effect.yieldNow);
    }
    expect(new Set(seen.map(({ body }) => body))).toEqual(new Set(["live", "refresh"]));
    expect(seen.every(({ instance }) => instance === room)).toBe(true);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});
