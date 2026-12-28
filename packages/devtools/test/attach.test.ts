import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import {
  type AttachOptions,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
} from "../src/attach";
import { encode } from "../src/encoder";
import type * as Protocol from "../src/protocol";
import { type Connection, closedPort, type Hub, run, startHub } from "./devtoolsTestFixtures";

class Desk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ seats: Box<number>; token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.sync(() => ({
          seats: Box.make(ctx.realm, 4),
          token: Frond.Sensitive.seal("desk-secret"),
        }));
      },
      { timeout: "unbounded" }
    ),
    operations: {
      book: Frond.Operation(
        function* (_ctx, seats: number) {
          return yield* Effect.succeed(seats);
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

/** The next snapshot answer on `connection`, skipping the events sent before it. */
const nextAnswer = async (connection: Connection): Promise<Protocol.SnapshotAnswer> => {
  for (;;) {
    const message = await connection.next();
    if (message._tag === "SnapshotAnswer") {
      return message;
    }
    if (message._tag !== "Event") {
      throw new Error(`the hub expected a snapshot answer and received ${message._tag}`);
    }
  }
};

/** Asks `connection` for a snapshot and answers what came back. */
const snapshot = async (
  connection: Connection,
  requestId: string
): Promise<Protocol.SnapshotAnswer> => {
  connection.send(JSON.stringify({ _tag: "SnapshotRequest", requestId }));
  return nextAnswer(connection);
};

/** The `count` next events on `connection`, each as its tag, seq and dropped count. */
const nextEvents = async (
  connection: Connection,
  count: number
): Promise<
  ReadonlyArray<{ readonly tag: string; readonly seq: number; readonly dropped: number }>
> => {
  const events = [];
  for (let index = 0; index < count; index += 1) {
    const { event, dropped } = await connection.nextEvent();
    events.push({ tag: event._tag, seq: event.seq, dropped });
  }
  return events;
};

let hub: Hub;
let runtime: TestRuntime;

beforeEach(async () => {
  hub = startHub();
  runtime = await run(Testing.start());
});

afterEach(async () => {
  await run(runtime.stop);
  hub.stop();
});

const optionsFor = (overrides: Partial<AttachOptions> = {}): AttachOptions => ({
  url: hub.url,
  realm: runtime.realm,
  reconnectDelay: "10 millis",
  ...overrides,
});

describe("ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED", () => {
  test("says hello with its name first, then sends node work's events in order", async () => {
    const attachment = attachDevtools(runtime, optionsFor({ name: "shop" }));
    const connection = await hub.connection();
    expect(await connection.next()).toStrictEqual({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: runtime.id,
      values: "full",
      actions: [],
      catalog: { nodes: [], workflows: [] },
      writes: false,
    });

    const desk = runtime.handle(Desk);
    await run(desk.read);
    expect(await run(desk.operations.book(2))).toBe(2);
    expect(await nextEvents(connection, 4)).toStrictEqual([
      { tag: "AcquireStarted", seq: 1, dropped: 0 },
      { tag: "AcquireEnded", seq: 2, dropped: 0 },
      { tag: "CallStarted", seq: 3, dropped: 0 },
      { tag: "CallEnded", seq: 4, dropped: 0 },
    ]);
    await attachment.close();
  });

  test("names itself frond when no name is given", async () => {
    const attachment = attachDevtools(runtime, optionsFor());
    const connection = await hub.connection();
    expect(await connection.next()).toStrictEqual({
      _tag: "Hello",
      version: 2,
      name: "frond",
      runtimeId: runtime.id,
      values: "full",
      actions: [],
      catalog: { nodes: [], workflows: [] },
      writes: false,
    });
    await attachment.close();
  });

  test("answers a snapshot request with the runtime's inspection, encoded", async () => {
    const attachment = attachDevtools(runtime, optionsFor());
    const connection = await hub.connection();
    await connection.next();
    await run(runtime.handle(Desk).read);

    const answer = await snapshot(connection, "r1");
    expect(answer.requestId).toBe("r1");
    expect(answer.entries).toStrictEqual(
      runtime.inspect().map((entry) => encode(entry, { realm: runtime.realm }))
    );
    expect(answer.entries[0]).toMatchObject({
      node: "Desk",
      state: "Ready",
      value: { seats: 4, token: "<redacted>" },
    });
    expect(JSON.stringify(answer)).not.toContain("desk-secret");
    await attachment.close();
  });

  test("ignores a frame that does not decode and answers the next request", async () => {
    const attachment = attachDevtools(runtime, optionsFor());
    const connection = await hub.connection();
    await connection.next();
    connection.send("not json");
    connection.send(JSON.stringify({ _tag: "SnapshotRequest" }));
    expect((await snapshot(connection, "r2")).requestId).toBe("r2");
    await attachment.close();
  });

  test("dials again when the hub closes, and sends what came meanwhile after a new hello", async () => {
    const attachment = attachDevtools(runtime, optionsFor({ reconnectDelay: "100 millis" }));
    const first = await hub.connection();
    await first.next();
    first.close();
    await first.closed;

    await run(runtime.handle(Desk).read);
    const second = await hub.connection();
    expect(await second.next()).toStrictEqual({
      _tag: "Hello",
      version: 2,
      name: "frond",
      runtimeId: runtime.id,
      values: "full",
      actions: [],
      catalog: { nodes: [], workflows: [] },
      writes: false,
    });
    expect(await nextEvents(second, 2)).toStrictEqual([
      { tag: "AcquireStarted", seq: 1, dropped: 0 },
      { tag: "AcquireEnded", seq: 2, dropped: 0 },
    ]);
    await attachment.close();
  });

  test("counts the writes its full backlog dropped while no hub was connected", async () => {
    const { realm } = runtime;
    const $count = Box.make(realm, 0, { name: "count" });
    const write = (value: number) => Realm.update(realm, (_read, set) => set($count, value));
    const attachment = attachDevtools(
      runtime,
      optionsFor({ backlogCapacity: 2, reconnectDelay: "200 millis", sorus: { writes: true } })
    );
    const first = await hub.connection();
    expect(await first.next()).toMatchObject({ _tag: "Hello", writes: true });
    first.close();
    await first.closed;
    // The attachment hears of the close after the hub does, and dials again after 200 ms.
    await Bun.sleep(50);
    for (const value of [1, 2, 3, 4, 5]) {
      write(value);
    }
    const second = await hub.connection();
    await second.next();
    const sent = [await second.next(), await second.next()];
    write(6);
    sent.push(await second.next());
    expect(
      sent.map((message) =>
        message._tag === "Written" ? [message.write.boxes[0]?.after, message.dropped] : message
      )
    ).toStrictEqual([
      [4, 3],
      [5, 0],
      [6, 0],
    ]);
    await attachment.close();
  });

  test("counts the events its full backlog dropped while no hub was connected", async () => {
    const attachment = attachDevtools(
      runtime,
      optionsFor({ backlogCapacity: 2, reconnectDelay: "200 millis" })
    );
    const first = await hub.connection();
    await first.next();
    first.close();
    await first.closed;

    const desk = runtime.handle(Desk);
    await run(desk.read);
    await run(desk.operations.book(1));
    await run(desk.operations.book(2));
    const second = await hub.connection();
    await second.next();
    expect(await nextEvents(second, 2)).toStrictEqual([
      { tag: "CallStarted", seq: 5, dropped: 4 },
      { tag: "CallEnded", seq: 6, dropped: 0 },
    ]);
    await attachment.close();
  });

  test("close ends the socket and resolves, and resolves again when called twice", async () => {
    const attachment = attachDevtools(runtime, optionsFor());
    const connection = await hub.connection();
    await connection.next();
    await attachment.close();
    await connection.closed;
    await attachment.close();
    expect(hub.accepted()).toBe(1);
  });

  test("throws, rejects and logs nothing when no hub listens or the url is malformed", async () => {
    const logged: Array<unknown> = [];
    const spies = (["error", "warn", "log", "info", "debug"] as const).map((level) =>
      spyOn(console, level).mockImplementation((...values: Array<unknown>) => {
        logged.push(values);
      })
    );
    try {
      const refused = attachDevtools(
        runtime,
        optionsFor({ url: `ws://127.0.0.1:${closedPort()}/attach` })
      );
      const malformed = attachDevtools(runtime, optionsFor({ url: "not a url" }));
      // No signal marks a failed dial, so the attachments get time to fail and dial again.
      await run(Effect.sleep("100 millis"));
      await refused.close();
      await malformed.close();
      await malformed.close();
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
    expect(logged).toStrictEqual([]);
  });

  test("throws a RangeError for an option out of range, before it dials", () => {
    expect(() => attachDevtools(runtime, optionsFor({ backlogCapacity: 0 }))).toThrow(RangeError);
    expect(() => attachDevtools(runtime, optionsFor({ depthLimit: 1.5 }))).toThrow(RangeError);
    expect(hub.accepted()).toBe(0);
  });

  test("answers a snapshot request with no entries once the runtime stopped", async () => {
    const attachment = attachDevtools(runtime, optionsFor());
    const connection = await hub.connection();
    await connection.next();
    await run(runtime.handle(Desk).read);
    expect((await snapshot(connection, "before")).entries).toHaveLength(1);

    await run(runtime.stop);
    expect((await snapshot(connection, "after")).entries).toStrictEqual([]);
    await attachment.close();
  });
});

/**
 * A server that notes when each dial came, refuses every dial it is not told to accept, and closes
 * each connection it accepts at once.
 */
const dialCounter = () => {
  const dials: Array<number> = [];
  let accepting = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, served) => {
      dials.push(performance.now());
      if (accepting > 0 && served.upgrade(request)) {
        accepting -= 1;
        return undefined;
      }
      return new Response("refused", { status: 403 });
    },
    websocket: {
      open: (socket) => socket.close(),
      message: () => undefined,
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}`,
    dials,
    /** The gaps between dials, in milliseconds. */
    gaps: () => dials.slice(1).map((at, index) => at - (dials[index] ?? at)),
    /** Accepts the next dial, then closes it. */
    acceptNext: () => {
      accepting += 1;
    },
    stop: () => server.stop(true),
  };
};

const waitFor = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds));

describe("dialing a hub that refuses", () => {
  test("dials less often the longer no dial opens", async () => {
    const server = dialCounter();
    const attachment = attachDevtools(
      runtime,
      optionsFor({ url: server.url, reconnectDelay: "5 millis" })
    );
    await waitFor(400);
    await attachment.close();
    server.stop();
    // Every 5 milliseconds would be about 80 dials; doubling up to 80 milliseconds is about 9.
    expect(server.dials.length).toBeGreaterThanOrEqual(4);
    expect(server.dials.length).toBeLessThan(20);
  });

  test("stops lengthening the wait at 16 times reconnectDelay", async () => {
    const server = dialCounter();
    const attachment = attachDevtools(
      runtime,
      optionsFor({ url: server.url, reconnectDelay: "10 millis" })
    );
    // Waits of 10, 20, 40, 80, then 160 milliseconds each: the eighth dial comes by about 790.
    await waitFor(1_300);
    await attachment.close();
    server.stop();
    const gaps = server.gaps();
    expect(gaps.length).toBeGreaterThanOrEqual(7);
    // Doubling with no cap would wait 320, then 640 milliseconds.
    for (const gap of gaps.slice(4, 7)) {
      expect(gap).toBeGreaterThanOrEqual(140);
      expect(gap).toBeLessThan(300);
    }
  });

  test("dials again after one reconnectDelay once a connection that opened ends", async () => {
    const server = dialCounter();
    const attachment = attachDevtools(
      runtime,
      optionsFor({ url: server.url, reconnectDelay: "40 millis" })
    );
    // Four refused dials put the next wait at 320 milliseconds.
    while (server.dials.length < 4) {
      await waitFor(5);
    }
    server.acceptNext();
    while (server.dials.length < 6) {
      await waitFor(5);
    }
    await attachment.close();
    server.stop();
    const [, , , , accepted] = server.dials;
    const [, , , , , next] = server.dials;
    expect((next ?? 0) - (accepted ?? 0)).toBeLessThan(200);
  });
});
