// The annotations on a log line an author's body writes: the runtime's id, the node, the
// incarnation and the work, as a span of the same work carries them, whether or not a tracer is
// present, and never the instance's key, which may hold an app's data.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Effect, Logger, References } from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { run, turns } from "./runtimeTestFixtures";

interface Line {
  readonly message: unknown;
  readonly annotations: Readonly<Record<string, unknown>>;
}

/** A runtime started where a logger keeps every line with its annotations, and no tracer is. */
const logged = () => {
  const lines: Array<Line> = [];
  const logger = Logger.make(({ message, fiber }) => {
    lines.push({
      message: Array.isArray(message) ? message[0] : message,
      annotations: { ...fiber.getRef(References.CurrentLogAnnotations) },
    });
  });
  const failures: Array<unknown> = [];
  const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
  const runtime = Effect.runSync(
    Effect.provide(
      makeRuntime({ closeTimeout: "30 seconds", realm: Realm.make(), scheduler }),
      Logger.layer([logger])
    )
  );
  return { runtime, lines, failures };
};

class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.structure<{ readonly room: string }>(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        yield* Effect.log("acquire");
        yield* Effect.addFinalizer(() => Effect.log("close"));
        return ctx.key.room;
      },
      { timeout: "unbounded" }
    ),
    live: Frond.Live(function* () {
      yield* Effect.log("live");
    }),
    operations: {
      post: Frond.Operation(
        function* (_ctx, text: string) {
          yield* Effect.log("post");
          return text;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: () => Effect.log("program"),
  recover: () => Effect.void,
});

describe("a body's log lines", () => {
  test("carry the runtime, the node, the incarnation and the work, and never the key", async () => {
    const { runtime, lines, failures } = logged();
    const room = runtime.handle(Room, { room: "secret-room" });
    expect((await run(room.read)).result).toBe("secret-room");
    expect(await run(room.operations.post("hello"))).toBe("hello");
    await run(turns);
    await run(room.evict);
    await run(runtime.workflow(SignOut));
    await run(runtime.stop);
    expect(failures).toEqual([]);

    const at = {
      "frond.runtime.id": runtime.id,
      "frond.node": "Room",
      "frond.incarnation": 1,
    };
    const byMessage = new Map(lines.map((line) => [line.message, line.annotations]));
    expect(byMessage.get("acquire")).toMatchObject({ ...at, "frond.job": expect.any(Number) });
    expect(byMessage.get("live")).toMatchObject({ ...at, "frond.live.run": expect.any(Number) });
    expect(byMessage.get("post")).toMatchObject({
      ...at,
      "frond.job": expect.any(Number),
      "frond.call": "post",
    });
    // A finalizer keeps the context it was added in, so its line carries the acquire's ids.
    expect(byMessage.get("close")).toMatchObject({
      ...at,
      "frond.job": byMessage.get("acquire")?.["frond.job"],
    });
    expect(byMessage.get("program")).toMatchObject({
      "frond.runtime.id": runtime.id,
      "frond.workflow": "SignOut",
      "frond.workflow.run": expect.any(Number),
    });
    expect(JSON.stringify(lines)).not.toContain("secret-room");
  });
});
