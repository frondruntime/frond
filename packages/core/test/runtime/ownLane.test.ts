// A body on a node's lane (its acquire, a refresh, an operation) that awaits a call or a refresh on
// the same node would wait on itself for good: the lane runs one job at a time, and the job awaited
// is queued behind the body awaiting it. Each such wait is refused at once, as a defect that names
// the mistake, by every way a body reaches its node: `context.self` and a handle, for an operation or the refresh. The
// live body runs beside the lane, so it may still call its node.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Effect, Exit } from "effect";
import { Frond } from "../../src/index";
import { host, run, turns } from "./runtimeTestFixtures";

type Reach = "self" | "handle" | "refresh";

// A handle's calls, as the body reaches them: the class cannot name its own handle's type.
interface Reached {
  readonly note: () => Effect.Effect<unknown, unknown>;
  readonly refresh: () => Effect.Effect<void, unknown>;
}

const nodeOf = (reach: () => Frond.Runtime) => {
  const log: Array<string> = [];
  // Set once the class is made, before any body runs.
  let handle: Reached = { note: () => Effect.void, refresh: () => Effect.void };
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(0);
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          log.push("refresh");
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      live: Frond.Live(function* (context) {
        const noted = yield* Effect.exit(context.self<Desk>().operations.note());
        log.push(`live ${Exit.isSuccess(noted) ? noted.value : "refused"}`);
      }),
      operations: {
        note: Frond.Operation(
          function* () {
            return yield* Effect.succeed("noted");
          },
          { admission: "queue", timeout: "unbounded" }
        ),
        file: Frond.Operation(
          function* (context, how: Reach) {
            if (how === "self") {
              yield* context.self<Desk>().operations.note();
            } else if (how === "handle") {
              yield* handle.note();
            } else {
              yield* handle.refresh();
            }
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const own = reach().handle(Desk);
  handle = { note: () => own.operations.note(), refresh: () => own.refresh() };
  return { Desk, log };
};

describe("a body that awaits its own node's lane", () => {
  for (const how of ["self", "handle", "refresh"] as const) {
    test(`is refused at once, reached through ${how}`, async () => {
      const { runtime } = host();
      const { Desk } = nodeOf(() => runtime);
      const desk = runtime.handle(Desk);
      const exit = await run(
        Effect.gen(function* () {
          yield* desk.read;
          const filing = yield* Effect.forkChild(Effect.exit(desk.operations.file(how)));
          yield* turns;
          return filing.pollUnsafe();
        })
      );
      const ended = exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
      expect(ended !== undefined && Exit.isFailure(ended)).toBe(true);
      expect(String(ended)).toContain("on its own lane");
      await run(runtime.stop);
    });
  }

  test("is refused at once from the acquire, which fails with the defect", async () => {
    const { runtime } = host();
    let reached: Reached = { note: () => Effect.void, refresh: () => Effect.void };
    class Early extends Frond.Node(
      {
        name: "Early",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.orDie(reached.note());
            return 0;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          note: Frond.Operation(
            function* () {
              return yield* Effect.succeed("noted");
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const early = runtime.handle(Early);
    reached = { note: () => early.operations.note(), refresh: () => Effect.void };
    const exit = await run(
      Effect.gen(function* () {
        const reading = yield* Effect.forkChild(Effect.exit(early.read));
        yield* turns;
        return reading.pollUnsafe();
      })
    );
    expect(String(exit)).toContain("the acquire of Early awaited operation note on its own lane");
    await run(runtime.stop);
  });

  test("is allowed from the live body, which runs beside the lane", async () => {
    const { runtime, realm, failures } = host();
    const { Desk, log } = nodeOf(() => runtime);
    const desk = runtime.handle(Desk);
    await run(
      Effect.gen(function* () {
        yield* desk.read;
        const unwatch = Realm.watch(
          realm,
          (read) => read(desk.state)._tag,
          () => undefined
        );
        yield* turns;
        unwatch();
      })
    );
    expect({ log, failures }).toEqual({ log: ["live noted"], failures: [] });
    await run(runtime.stop);
  });
});
