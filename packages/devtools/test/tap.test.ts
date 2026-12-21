import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Cause, Data, Effect, Logger } from "effect";
import { ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools } from "../src/attach";
import type * as Protocol from "../src/protocol";
import {
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as makeTap,
  type Tap,
} from "../src/tap";
import { type Connection, type Hub, run, startHub } from "./devtoolsTestFixtures";

class Till extends Frond.Node(
  {
    name: "Till",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<never>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.die(new Error("drawer jammed"));
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Door extends Frond.Node(
  {
    name: "Door",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("door");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      open: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Locked(), {
            Locked: { recovery: "none", report: "expected" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

class Locked extends Data.TaggedError("Locked") {}

/** The next message on `connection` that is not an event, skipping the events before it. */
const nextOther = async (connection: Connection): Promise<Protocol.AttachMessage> => {
  for (;;) {
    const message = await connection.next();
    if (message._tag !== "Event") {
      return message;
    }
  }
};

/** Logs `message` at the warning level through `tap`'s logger alone, annotated with `where`. */
const logThrough = (tap: Tap, message: string, where: Record<string, unknown> = {}) =>
  run(
    Effect.logWarning(message).pipe(
      Effect.annotateLogs(where),
      Effect.provide(Logger.layer([tap.logger]))
    )
  );

let hub: Hub;
let runtime: Frond.Runtime;
let tap: Tap;

beforeEach(async () => {
  hub = startHub();
  tap = makeTap();
  runtime = await run(
    Frond.Runtime.start({
      closeTimeout: "unbounded",
      realm: Realm.make(),
      reporters: [tap.reporter],
    })
  );
});

afterEach(async () => {
  await run(runtime.stop);
  hub.stop();
});

describe("DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED", () => {
  test("sends what it kept before the attachment, then what arrives, each once", async () => {
    await run(Effect.exit(runtime.handle(Till).read));
    await logThrough(tap, "drawer low", { "frond.runtime.id": runtime.id });
    // The reporter reads its queue in a fiber of its own, so the report may land after the line.
    const attachment = attachDevtools(runtime, {
      url: hub.url,
      reconnectDelay: "10 millis",
      tap,
    });
    const connection = await hub.connection();
    expect((await connection.next())._tag).toBe("Hello");
    const kept = [await nextOther(connection), await nextOther(connection)];
    const report = kept.find((message) => message._tag === "Reported");
    const line = kept.find((message) => message._tag === "Logged");
    expect(report).toMatchObject({
      _tag: "Reported",
      dropped: 0,
      report: { code: "frond/defect", runtime: runtime.id, node: { name: "Till", incarnation: 1 } },
    });
    expect(line).toMatchObject({
      _tag: "Logged",
      dropped: 0,
      log: {
        level: "WARN",
        message: "drawer low",
        annotations: { "frond.runtime.id": runtime.id },
      },
    });

    await logThrough(tap, "drawer empty");
    expect(await nextOther(connection)).toMatchObject({
      _tag: "Logged",
      dropped: 0,
      log: { message: "drawer empty", annotations: {} },
    });
    await attachment.close();
  });

  test("writes a logged cause out, and counts what its full buffer dropped", async () => {
    const small = makeTap({ capacity: 1 });
    await logThrough(small, "first");
    await run(
      Effect.logError("second", Cause.die(new Error("spilled"))).pipe(
        Effect.provide(Logger.layer([small.logger]))
      )
    );
    const attachment = attachDevtools(runtime, {
      url: hub.url,
      reconnectDelay: "10 millis",
      tap: small,
    });
    const connection = await hub.connection();
    await connection.next();
    const message = await nextOther(connection);
    expect(message).toMatchObject({ _tag: "Logged", dropped: 1, log: { level: "ERROR" } });
    expect(message._tag === "Logged" ? message.log.cause : undefined).toContain("spilled");
    await attachment.close();
  });

  test("counts nothing dropped for what an earlier attachment already sent", async () => {
    await logThrough(tap, "first");
    const first = attachDevtools(runtime, { url: hub.url, reconnectDelay: "10 millis", tap });
    const before = await hub.connection();
    await before.next();
    expect(await nextOther(before)).toMatchObject({ _tag: "Logged", dropped: 0 });
    await first.close();

    await logThrough(tap, "second");
    const second = attachDevtools(runtime, { url: hub.url, reconnectDelay: "10 millis", tap });
    const after = await hub.connection();
    await after.next();
    expect(await nextOther(after)).toMatchObject({
      _tag: "Logged",
      dropped: 0,
      log: { message: "second" },
    });
    await second.close();
  });

  test("sends an expected failure's report too, marked expected", async () => {
    await run(Effect.exit(runtime.handle(Door).operations.open()));
    const attachment = attachDevtools(runtime, { url: hub.url, reconnectDelay: "10 millis", tap });
    const connection = await hub.connection();
    await connection.next();
    expect(await nextOther(connection)).toMatchObject({
      _tag: "Reported",
      report: { code: "Locked", report: "expected", node: { name: "Door" } },
    });
    await attachment.close();
  });

  test("throws a RangeError for a capacity out of range", () => {
    expect(() => makeTap({ capacity: 0 })).toThrow(RangeError);
    expect(() => makeTap({ capacity: 1.5 })).toThrow(RangeError);
  });
});
