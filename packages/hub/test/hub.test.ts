import { afterEach, describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import {
  type Attachment,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as makeTap,
} from "@frondruntime/devtools";
import { Box, Realm } from "@frondruntime/sorus";
import { Duration, Effect, Logger } from "effect";
import { makeHub } from "../src/hub";
import type { Observed } from "../src/index";
import { type HubReads, localReads } from "../src/reads";
import { rebuild } from "../src/recording";
import {
  type Answer,
  eventFrame,
  eventually,
  type FakeAttachment,
  failureOf,
  followerOf,
  openFake,
  run,
  startHub,
  successOf,
  type TestClient,
  type TestHub,
} from "./hubTestFixtures";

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

class Booking extends Frond.Node(
  {
    name: "Booking",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ booked: number }>(),
    dependencies: Frond.Dependencies(() => ({ desk: Frond.Dependency.on(Desk) })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        const booked = yield* ctx.dependencies.desk.operations.book(2);
        return { booked };
      },
      { timeout: "unbounded" }
    ),
  }
) {}

type Summary = {
  readonly runtime: string;
  readonly runtimeId: string;
  readonly values: string;
  readonly actions: ReadonlyArray<string>;
  readonly writes: boolean;
  readonly attached: boolean;
  readonly fill: number;
  readonly dropped: number;
};

// Everything a test opens, closed after it in reverse order, whatever it asserted.
const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const hubWith = async (options: Parameters<typeof startHub>[0] = {}) => {
  const hub = await startHub(options);
  cleanups.push(hub.stop);
  const client = await followerOf(hub.readUrl);
  return { hub, client };
};

const runtimeOn = async (hub: TestHub, name = "shop") => {
  const runtime: TestRuntime = await run(Testing.start());
  cleanups.push(() => run(runtime.stop));
  const attachment: Attachment = attachDevtools(runtime, {
    url: hub.attachUrl,
    name,
    realm: runtime.realm,
    reconnectDelay: "10 millis",
  });
  cleanups.push(attachment.close);
  return { runtime, attachment };
};

const runtimes = async (client: TestClient): Promise<ReadonlyArray<Summary>> =>
  successOf(await client.call("list_runtimes"))["runtimes"] as ReadonlyArray<Summary>;

const summaryOf = async (client: TestClient, runtime: string): Promise<Summary | undefined> =>
  (await runtimes(client)).find((each) => each.runtime === runtime);

/** Waits until the hub lists `runtime` as attached, or not. */
const untilAttached = (client: TestClient, runtime: string, attached = true) =>
  eventually(
    () => summaryOf(client, runtime),
    (summary) => summary?.attached === attached
  );

const eventsOf = (answer: Answer) =>
  successOf(answer)["events"] as ReadonlyArray<{ readonly _tag: string; readonly seq: number }>;

/**
 * Waits until the hub holds at least `count` events of `runtime`. A read can land before the
 * hub has handled the attachment's Hello, so a runtime the hub has not heard of yet counts as
 * holding no events.
 */
const untilEvents = (client: TestClient, runtime: string, count: number) =>
  eventually(
    async () => {
      const answer = await client.call("read_events", { runtime });
      return !answer.ok && failureOf(answer) === "RuntimeNotFound" ? [] : eventsOf(answer);
    },
    (events) => events.length >= count
  );

describe("the hub's reads, through a follower of it", () => {
  test("lists an attached runtime with its fill, and keeps its events once it detaches", async () => {
    const { hub, client } = await hubWith();
    const { runtime, attachment } = await runtimeOn(hub);
    await untilAttached(client, "shop");
    await run(runtime.handle(Desk).read);
    await untilEvents(client, "shop", 2);
    expect(successOf(await client.call("list_runtimes"))).toStrictEqual({
      ringSize: 10_000,
      runtimes: [
        {
          runtime: "shop",
          runtimeId: runtime.id,
          values: "full",
          actions: [],
          writes: false,
          attached: true,
          fill: 2,
          dropped: 0,
        },
      ],
    });

    await attachment.close();
    await untilAttached(client, "shop", false);
    const events = eventsOf(await client.call("read_events", { runtime: "shop" }));
    expect(events.map((event) => event._tag)).toStrictEqual(["AcquireStarted", "AcquireEnded"]);
    expect(failureOf(await client.call("read_state", { runtime: "shop" }))).toBe("RuntimeDetached");
  });

  test("lists the runtime's own id, the prefix of its failure reports' ids", async () => {
    const { hub, client } = await hubWith();
    const { runtime } = await runtimeOn(hub);
    await untilAttached(client, "shop");
    class Till extends Frond.Node(
      {
        name: "Till",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("jammed" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await run(Effect.flip(runtime.handle(Till).read));
    const report = Frond.Report.from(error);
    const listed = await summaryOf(client, "shop");
    expect(report?.id.startsWith(`${listed?.runtimeId}:`)).toBe(true);
    expect(report?.runtime).toBe(listed?.runtimeId);
  });

  test("read_state lists every instance without its values, and read_node reads one in full", async () => {
    const { hub, client } = await hubWith();
    const { runtime } = await runtimeOn(hub);
    await untilAttached(client, "shop");
    await run(runtime.handle(Booking).read);

    const state = successOf(await client.call("read_state", { runtime: "shop" }));
    expect(state).toStrictEqual({
      instances: [
        {
          node: "Booking",
          keyText: "",
          incarnation: 1,
          state: "Ready",
          busy: false,
          landedAt: expect.any(Number),
          revision: 1,
          validity: { _tag: "Current" },
          dependencies: [{ node: "Desk", keyText: "" }],
        },
        {
          node: "Desk",
          keyText: "",
          incarnation: 2,
          state: "Ready",
          busy: false,
          landedAt: expect.any(Number),
          revision: 1,
          validity: { _tag: "Current" },
          dependencies: [],
        },
      ],
    });

    const desk = successOf(
      await client.call("read_node", { runtime: "shop", node: "Desk", keyText: "" })
    );
    expect(desk).toMatchObject({
      node: "Desk",
      keyText: "",
      state: "Ready",
      value: { seats: 4, token: "<redacted>" },
    });
    expect(JSON.stringify(desk)).not.toContain("desk-secret");
    const booking = successOf(
      await client.call("read_node", { runtime: "shop", node: "Booking", keyText: "" })
    );
    expect(booking).toMatchObject({ node: "Booking", value: { booked: 2 } });
  });

  test("an instance at rest leaves read_state, and read_timeline still answers its events", async () => {
    const { hub, client } = await hubWith();
    const { runtime } = await runtimeOn(hub);
    await untilAttached(client, "shop");
    const desk = runtime.handle(Desk);
    await run(desk.read);
    await run(desk.evict);
    // The acquire's start and end, then the incarnation's end and its close's start and end.
    await untilEvents(client, "shop", 5);

    const state = successOf(await client.call("read_state", { runtime: "shop" }));
    expect(state).toStrictEqual({ instances: [] });
    expect(
      failureOf(await client.call("read_node", { runtime: "shop", node: "Desk", keyText: "" }))
    ).toBe("NodeNotFound");
    const timeline = eventsOf(
      await client.call("read_timeline", { runtime: "shop", node: "Desk", keyText: "" })
    ).map((event) => event._tag);
    expect(timeline).toStrictEqual([
      "AcquireStarted",
      "AcquireEnded",
      "IncarnationEnded",
      "CloseStarted",
      "CloseEnded",
    ]);

    // The key is listed again under its node and key text, with a new incarnation number: the
    // runtime numbers incarnations and jobs from one count, so the evict's close took 2.
    await run(desk.read);
    const next = successOf(await client.call("read_state", { runtime: "shop" }));
    expect(next).toMatchObject({ instances: [{ node: "Desk", keyText: "", incarnation: 3 }] });
  });

  test("answers NodeNotFound for an unknown instance and RuntimeNotFound for an unknown runtime", async () => {
    const { hub, client } = await hubWith();
    await runtimeOn(hub);
    await untilAttached(client, "shop");
    const missingNode = await client.call("read_node", {
      runtime: "shop",
      node: "Desk",
      keyText: '{"id":"missing"}',
    });
    expect(failureOf(missingNode)).toBe("NodeNotFound");
    expect(missingNode.ok ? "" : missingNode.failure.message).toContain("read_state");
    for (const name of ["read_state", "read_events"]) {
      const missing = await client.call(name, { runtime: "nowhere" });
      expect(failureOf(missing)).toBe("RuntimeNotFound");
      expect(missing.ok ? "" : missing.failure.message).toContain("list_runtimes");
    }
    const missingRuntime = await client.call("read_node", {
      runtime: "nowhere",
      node: "Desk",
      keyText: "",
    });
    expect(failureOf(missingRuntime)).toBe("RuntimeNotFound");
  });

  test("read_events answers oldest first, the newest limit, and only after afterIndex", async () => {
    const { hub, client } = await hubWith();
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "raw");
    for (let seq = 1; seq <= 5; seq += 1) {
      fake.send(eventFrame(seq));
    }
    await untilEvents(client, "raw", 5);
    const seqs = async (input: Record<string, unknown>) =>
      eventsOf(await client.call("read_events", { runtime: "raw", ...input })).map(
        (event) => event.seq
      );
    expect(await seqs({})).toStrictEqual([1, 2, 3, 4, 5]);
    expect(await seqs({ limit: 2 })).toStrictEqual([4, 5]);
    // Each event is one record here, so its index is its seq.
    expect(await seqs({ afterIndex: 3 })).toStrictEqual([4, 5]);
    expect(await seqs({ afterIndex: 1, limit: 2 })).toStrictEqual([4, 5]);
    expect(await seqs({ afterIndex: 5 })).toStrictEqual([]);
  });

  test("read_events with tag or node answers only the matches, the newest limit of them", async () => {
    const { hub, client } = await hubWith();
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    // untilEvents throws on a read that comes before the Hello lands, so wait for the Hello first.
    await untilAttached(client, "raw");
    const sent = [
      { _tag: "AcquireStarted", node: "Desk", keyText: "", incarnation: 1, job: 1 },
      { _tag: "AcquireStarted", node: "Booking", keyText: "", incarnation: 2, job: 2 },
      { _tag: "AcquireEnded", node: "Desk", keyText: "", incarnation: 1, job: 1, end: "Success" },
      { _tag: "WorkflowStarted", workflow: "Desk", run: 1 },
      {
        _tag: "AcquireEnded",
        node: "Booking",
        keyText: "",
        incarnation: 2,
        job: 2,
        end: "Success",
      },
    ];
    sent.forEach((event, index) => {
      fake.send(eventFrame(index + 1, event._tag, 0, event));
    });
    await untilEvents(client, "raw", sent.length);
    const seqs = async (input: Record<string, unknown>) =>
      eventsOf(await client.call("read_events", { runtime: "raw", ...input })).map(
        (event) => event.seq
      );
    expect(await seqs({ tag: "AcquireEnded" })).toStrictEqual([3, 5]);
    expect(await seqs({ node: "Desk" })).toStrictEqual([1, 3]);
    expect(await seqs({ node: "Booking", tag: "AcquireStarted" })).toStrictEqual([2]);
    expect(await seqs({ tag: "AcquireStarted", limit: 1 })).toStrictEqual([2]);
    expect(await seqs({ tag: "AcquireStarted", afterIndex: 1 })).toStrictEqual([2]);
    expect(await seqs({ tag: "WorkflowStarted" })).toStrictEqual([4]);
    expect(await seqs({ tag: "Nothing" })).toStrictEqual([]);
  });

  test("read_timeline answers one incarnation's or one job's events in order", async () => {
    const { hub, client } = await hubWith();
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "raw");
    const desk = { node: "Desk", keyText: "" };
    const sent = [
      { _tag: "AcquireStarted", ...desk, incarnation: 1, job: 1 },
      { _tag: "AcquireStarted", node: "Booking", keyText: "", incarnation: 2, job: 2 },
      { _tag: "AcquireEnded", ...desk, incarnation: 1, job: 1, end: "Success" },
      { _tag: "CallStarted", ...desk, incarnation: 1, job: 2, call: "book" },
      { _tag: "LiveStarted", ...desk, incarnation: 1, run: 1 },
      { _tag: "CallEnded", ...desk, incarnation: 1, job: 2, call: "book", end: "Success" },
      { _tag: "IncarnationEnded", ...desk, incarnation: 1, reason: { _tag: "Refresh" } },
      { _tag: "CloseStarted", ...desk, incarnation: 1, job: 3 },
      { _tag: "AcquireStarted", ...desk, incarnation: 2, job: 4 },
      { _tag: "CloseEnded", ...desk, incarnation: 1, job: 3, end: "Success" },
    ];
    sent.forEach((event, index) => {
      fake.send(eventFrame(index + 1, event._tag, 0, event));
    });
    await untilEvents(client, "raw", sent.length);
    const timeline = async (input: Record<string, unknown>) =>
      eventsOf(await client.call("read_timeline", { runtime: "raw", ...desk, ...input })).map(
        (event) => event.seq
      );
    expect(await timeline({ incarnation: 1 })).toStrictEqual([1, 3, 4, 5, 6, 7, 8, 10]);
    expect(await timeline({ incarnation: 2 })).toStrictEqual([9]);
    expect(await timeline({ job: 2 })).toStrictEqual([4, 6]);
    expect(await timeline({ incarnation: 1, job: 3 })).toStrictEqual([8, 10]);
    expect(await timeline({ incarnation: 2, job: 3 })).toStrictEqual([]);
    expect(await timeline({})).toStrictEqual([1, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(failureOf(await client.call("read_timeline", { runtime: "nowhere", ...desk }))).toBe(
      "RuntimeNotFound"
    );
  });

  test("stores and returns an event of a tag it has never heard of unchanged", async () => {
    const { hub, client } = await hubWith();
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "raw");
    const frame = eventFrame(1, "WorkflowStepped");
    const event = { ...frame.event, step: { name: "charge", attempt: 2 } };
    fake.send({ ...frame, event });
    const [stored] = await untilEvents(client, "raw", 1);
    expect(stored).toStrictEqual(event);
  });

  test("counts the events a full ring drops and the events the attachment says it lost", async () => {
    const { hub, client } = await hubWith({ ringSize: 3 });
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "raw");
    for (let seq = 1; seq <= 5; seq += 1) {
      fake.send(eventFrame(seq));
    }
    fake.send(eventFrame(8, "AcquireEnded", 2));
    const events = await eventually(
      async () => eventsOf(await client.call("read_events", { runtime: "raw" })),
      (stored) => stored.at(-1)?.seq === 8
    );
    expect(events.map((event) => event.seq)).toStrictEqual([4, 5, 8]);
    expect(await summaryOf(client, "raw")).toStrictEqual({
      runtime: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
      writes: false,
      attached: true,
      fill: 3,
      dropped: 5,
    });
  });

  test("gives two live attachments of one name distinct ids, and a redial its old id and ring", async () => {
    const { hub, client } = await hubWith();
    const first = await openFake(hub.attachUrl);
    first.send({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    first.send(eventFrame(1));
    await untilAttached(client, "shop");
    const second = await openFake(hub.attachUrl);
    cleanups.push(second.close);
    second.send({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "shop-2");

    await first.close();
    await untilAttached(client, "shop", false);
    const redial = await openFake(hub.attachUrl);
    cleanups.push(redial.close);
    redial.send({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    redial.send(eventFrame(2));
    await untilAttached(client, "shop");
    const events = await untilEvents(client, "shop", 2);
    expect(events.map((event) => event.seq)).toStrictEqual([1, 2]);
    expect((await runtimes(client)).map((each) => each.runtime)).toStrictEqual(["shop", "shop-2"]);
  });

  test("answers AnswerTimedOut when an attached runtime does not answer", async () => {
    const { hub, client } = await hubWith({ answerTimeout: "100 millis" });
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "paused",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "paused");
    const answer = await client.call("read_state", { runtime: "paused" });
    expect(failureOf(answer)).toBe("AnswerTimedOut");
    expect(JSON.parse(fake.received[0] ?? "{}")).toMatchObject({ _tag: "SnapshotRequest" });
  });

  test("a read takes only an answer of the kind it asked for, under its id", async () => {
    const { hub, client } = await hubWith({ answerTimeout: "5 seconds" });
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "shop");
    const answered = client.call("read_state", { runtime: "shop" });
    const requestId = await requestOf(fake, 0);
    fake.send({ _tag: "ActionAnswer", requestId, outcome: { _tag: "Done" } });
    const entry = { node: "Desk", keyText: "", incarnation: 1, state: "Ready" };
    fake.send({ _tag: "SnapshotAnswer", requestId, entries: [entry] });
    expect(await answered).toStrictEqual({ ok: true, value: { instances: [entry] } });
  }, 2_000);

  // The answer timeout is longer than the test's own, so only the close can answer the read.
  test("answers RuntimeDetached to a read still waiting when its attachment closes", async () => {
    const { hub, client } = await hubWith({ answerTimeout: "5 seconds" });
    const fake = await openFake(hub.attachUrl);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "shop",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "shop");
    const pending = client.call("read_state", { runtime: "shop" });
    await eventually(
      async () => fake.received.length,
      (count) => count >= 1
    );
    await fake.close();
    expect(failureOf(await pending)).toBe("RuntimeDetached");
  }, 2_000);

  test("closes a connection whose Hello names another protocol version", async () => {
    const { hub, client } = await hubWith();
    const fake = await openFake(hub.attachUrl);
    fake.send({
      _tag: "Hello",
      version: 3,
      name: "future",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    expect(await fake.closed).toBe(1002);
    expect(await runtimes(client)).toStrictEqual([]);
  });
});

describe("following a hub", () => {
  test("answers HubUnreachable once the hub it follows has stopped", async () => {
    const { hub, client } = await hubWith();
    expect(await runtimes(client)).toStrictEqual([]);
    await hub.stop();
    const answer = await client.call("list_runtimes");
    expect(failureOf(answer)).toBe("HubUnreachable");
    expect(answer.ok ? "" : answer.failure.message).toContain("frond-hub");
  });

  test("answers HubUnreachable for a read the hub was still answering when it stopped", async () => {
    const { hub, client } = await hubWith();
    // A runtime that never answers a snapshot, so the read waits in the hub until it stops.
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    });
    await untilAttached(client, "raw");
    const pending = client.call("read_state", { runtime: "raw" });
    await eventually(
      async () => fake.received.length,
      (count) => count > 0
    );
    await hub.stop();
    expect(failureOf(await pending)).toBe("HubUnreachable");
  });

  test("stops at once while an app is attached", async () => {
    const { hub, client } = await hubWith();
    const runtime: TestRuntime = await run(Testing.start());
    cleanups.push(() => run(runtime.stop));
    const attachment = attachDevtools(runtime, {
      url: hub.attachUrl,
      name: "shop",
      reconnectDelay: "10 millis",
    });
    cleanups.push(attachment.close);
    await untilAttached(client, "shop", true);
    const began = Date.now();
    await hub.stop();
    expect(Date.now() - began).toBeLessThan(1000);
  });

  test("answers HubAnswerUnreadable from every read when the port holds a hub of another version", async () => {
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ hub: "frond-hub", version: 3 }),
    });
    cleanups.push(() => other.stop(true));
    const client = await followerOf(`http://127.0.0.1:${other.port}/read`);
    for (const [name, input] of [
      ["list_runtimes", {}],
      ["read_state", { runtime: "shop" }],
      ["read_node", { runtime: "shop", node: "Desk", keyText: "" }],
      ["read_events", { runtime: "shop" }],
      ["read_timeline", { runtime: "shop", node: "Desk", keyText: "" }],
    ] as const) {
      const answer = await client.call(name, input);
      expect(failureOf(answer)).toBe("HubAnswerUnreadable");
      expect(answer.ok ? "" : answer.failure.message).toContain("--port");
    }
  });
});

describe("the hub's loopback checks", () => {
  const read = (hub: TestHub, path: string, headers: Record<string, string> = {}) =>
    fetch(`${hub.readUrl}${path}`, { headers });

  test("serves the read routes to a request with no Origin and a loopback Host", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    for (const host of [`127.0.0.1:${hub.port}`, `localhost:${hub.port}`, "[::1]"]) {
      const response = await read(hub, "/runtimes", { host });
      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({ ringSize: 10_000, runtimes: [] });
    }
    const identity = await read(hub, "/hub");
    expect(await identity.json()).toStrictEqual({ hub: "frond-hub", version: 2 });
  });

  test("answers a failed read with a non-2xx status and its tag and message", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    const response = await read(hub, "/state?runtime=nowhere");
    expect(response.ok).toBe(false);
    expect(await response.json()).toMatchObject({ _tag: "RuntimeNotFound" });
  });

  test("refuses a request whose Host is not a loopback name", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    const routes = await read(hub, "/runtimes", { host: "evil.example" });
    expect(routes.status).toBe(403);
    const attach = await fetch(`${hub.base}/attach`, { headers: { host: "evil.example:17391" } });
    expect(attach.status).toBe(403);
  });

  test("refuses a read that carries an Origin, even a loopback one", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    for (const path of ["/hub", "/runtimes", "/state?runtime=shop", "/events?runtime=shop"]) {
      for (const origin of ["http://evil.example", `http://127.0.0.1:${hub.port}`]) {
        const response = await read(hub, path, { origin });
        expect(response.status).toBe(403);
      }
    }
  });

  test("takes an attachment from a loopback page and refuses one from another site", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    const local = await openFake(hub.attachUrl, { origin: "http://localhost:5173" });
    await local.close();
    const refused = await fetch(`${hub.base}/attach`, {
      headers: {
        origin: "http://evil.example",
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    expect(refused.status).toBe(403);
    await expect(openFake(hub.attachUrl, { origin: "http://evil.example" })).rejects.toThrow();
  });
});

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

type LogEntry = { readonly index: number; readonly kind: string } & {
  readonly [key: string]: unknown;
};

const recordsOf = (answer: Answer) => successOf(answer)["records"] as ReadonlyArray<LogEntry>;

describe("search_log", () => {
  test("finds events, reports and log lines in one log, by kind, code, node and text", async () => {
    const { hub, client } = await hubWith();
    const tap = makeTap();
    const logged = Logger.layer([tap.logger], { mergeWithExisting: true });
    const runtime = await run(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [tap.reporter],
      }).pipe(Effect.provide(logged))
    );
    cleanups.push(() => run(runtime.stop));
    const attachment = attachDevtools(runtime, {
      url: hub.attachUrl,
      name: "till",
      reconnectDelay: "10 millis",
      tap,
    });
    cleanups.push(attachment.close);
    await untilAttached(client, "till");

    await run(Effect.exit(runtime.handle(Till).read));
    await run(
      Effect.logWarning("drawer low").pipe(
        Effect.annotateLogs({ "frond.node": "Till", "frond.incarnation": 1 }),
        Effect.provide(logged)
      )
    );
    const all = await eventually(
      async () => recordsOf(await client.call("search_log", { runtime: "till" })),
      // The failed acquire's close ends after the read answers, so its events can reach the hub
      // after the log line: wait for every record this test makes before taking the snapshot.
      (records) =>
        records.some((record) => record.kind === "report") &&
        records.some((record) => record.kind === "log") &&
        records.some(
          (record) => (record["event"] as { _tag?: unknown } | undefined)?._tag === "CloseEnded"
        )
    );
    expect(all.map((record) => record.index)).toStrictEqual(all.map((_, at) => at + 1));
    expect(new Set(all.map((record) => record.kind))).toStrictEqual(
      new Set(["event", "report", "log"])
    );

    const reports = recordsOf(
      await client.call("search_log", { runtime: "till", code: "frond/defect" })
    );
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      kind: "report",
      report: { code: "frond/defect", node: { name: "Till", incarnation: 1 } },
    });

    const lines = recordsOf(
      await client.call("search_log", { runtime: "till", kind: "log", node: "Till" })
    );
    expect(lines.map((record) => (record["log"] as { message: unknown }).message)).toStrictEqual([
      "drawer low",
    ]);
    const jammed = recordsOf(await client.call("search_log", { runtime: "till", text: "JAMMED" }));
    expect(jammed.map((record) => record.kind)).toContain("report");
    const last = all.at(-1)?.index ?? 0;
    expect(
      recordsOf(await client.call("search_log", { runtime: "till", afterIndex: last }))
    ).toStrictEqual([]);
    expect(
      eventsOf(await client.call("read_events", { runtime: "till" })).every(
        (event) => typeof event.seq === "number"
      )
    ).toBe(true);
  });
});

describe("the hub's observer", () => {
  test("sees every frame received and sent, as its text, and the close, in order", async () => {
    const observed: Array<Observed> = [];
    const { hub, client } = await hubWith({
      answerTimeout: "50 millis",
      observe: (each) => {
        observed.push(each);
        throw new Error("an observer that throws breaks nothing");
      },
    });
    const fake = await openFake(hub.attachUrl);
    const hello = {
      _tag: "Hello",
      version: 2,
      name: "raw",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: [],
    };
    fake.send(hello);
    fake.send("not a message");
    fake.send(eventFrame(1));
    await untilEvents(client, "raw", 1);
    expect(failureOf(await client.call("read_state", { runtime: "raw" }))).toBe("AnswerTimedOut");
    await fake.close();
    await untilAttached(client, "raw", false);

    expect(observed.map((each) => each._tag)).toStrictEqual([
      "Received",
      "Received",
      "Received",
      "Sent",
      "Closed",
    ]);
    expect(new Set(observed.map((each) => each.connection))).toStrictEqual(new Set([1]));
    const frames = observed.flatMap((each) => (each._tag === "Closed" ? [] : [each.frame]));
    expect(frames.slice(0, 3)).toStrictEqual([
      JSON.stringify(hello),
      JSON.stringify("not a message"),
      JSON.stringify(eventFrame(1)),
    ]);
    expect(JSON.parse(frames[3] ?? "")).toMatchObject({ _tag: "SnapshotRequest" });
    expect(observed.every((each) => Number.isFinite(each.at))).toBe(true);
  });
});

// One read's answer now: its value, or its failure's tag and message. Every read it is given
// answers from what the hub holds, so it runs to its end at once.
const settled = (
  read: Effect.Effect<unknown, { readonly _tag: string; readonly message: string }>
) =>
  Effect.runSync(
    Effect.match(read, {
      onSuccess: (value) => ({ value }),
      onFailure: (error) => ({ failure: { _tag: error._tag, message: error.message } }),
    })
  );

// What the hub's log reads answer now, for two runtimes and one it never heard of, as one text.
const logAnswers = (reads: HubReads): string =>
  JSON.stringify([
    settled(reads.listRuntimes()),
    ...["shop", "shop-2", "nowhere"].flatMap((runtime) => [
      ...[{}, { limit: 2 }, { afterIndex: 3 }, { tag: "AcquireEnded" }].map((query) =>
        settled(reads.readEvents({ runtime, ...query }))
      ),
      settled(reads.readEvents({ runtime, node: "Desk", keyText: "" })),
      ...[{}, { kind: "log" as const }, { afterIndex: 2, limit: 1 }].map((query) =>
        settled(reads.searchLog({ runtime, ...query }))
      ),
    ]),
  ]);

const helloFrame = (name: string, runtimeId: string, version = 2) => ({
  _tag: "Hello",
  version,
  name,
  runtimeId,
  values: "full",
  actions: [],
});

// The request id of the `at`th frame the hub sent the fake, once it arrived.
const requestOf = async (fake: FakeAttachment, at: number): Promise<string> => {
  for (let attempt = 0; attempt < 1000 && fake.received.length <= at; attempt += 1) {
    await run(Effect.sleep("1 millis"));
  }
  return (JSON.parse(fake.received[at] ?? "{}") as { readonly requestId: string }).requestId;
};

describe("a replay", () => {
  test("a hub rebuilt from what its observer saw answers as the live hub did after every line", async () => {
    const records: Array<Observed> = [];
    // The live hub's answers as each record was observed, before the hub applied it: entry `i`
    // is the state that records 0 to `i - 1` built.
    const before: Array<string> = [];
    const live: { reads?: HubReads } = {};
    const { hub, client } = await hubWith({
      ringSize: 3,
      answerTimeout: "250 millis",
      observe: (each) => {
        records.push(each);
        if (live.reads !== undefined) {
          before.push(logAnswers(live.reads));
        }
      },
    });
    live.reads = hub.reads;
    const sawRecord = (seen: (each: Observed) => boolean) =>
      eventually(
        async () => records.some(seen),
        (done) => done
      );
    const lastIndexOf = async (runtime: string) =>
      successOf(await client.call("read_events", { runtime }))["lastIndex"];

    // Connection 1: an event before any Hello and a frame that is no message, both ignored, then
    // six events into a ring of three, the last reporting two lost before it.
    const first = await openFake(hub.attachUrl);
    first.send(eventFrame(1));
    first.send("not a message");
    first.send(helloFrame("shop", "runtime_1"));
    for (const seq of [1, 2, 3, 4, 5]) {
      first.send(eventFrame(seq));
    }
    first.send(eventFrame(6, "AcquireEnded", 2));
    await eventually(
      () => summaryOf(client, "shop"),
      (summary) => summary?.dropped === 5
    );

    // Connection 2: the same name while the first holds it, and one log line.
    const second = await openFake(hub.attachUrl);
    second.send(helloFrame("shop", "runtime_2"));
    await untilAttached(client, "shop-2");
    second.send({
      _tag: "Logged",
      log: { level: "INFO", at: 1_700_000_000_100, message: "seated", annotations: {} },
      dropped: 0,
    });
    await eventually(
      () => summaryOf(client, "shop-2"),
      (summary) => summary?.fill === 1
    );

    await first.close();
    await untilAttached(client, "shop", false);

    // Connection 3: a Hello of another version, refused.
    const refused = await openFake(hub.attachUrl);
    refused.send(helloFrame("shop", "runtime_3", 1));
    expect(await refused.closed).toBe(1002);
    await sawRecord((each) => each._tag === "Closed" && each.connection === 3);

    // Connection 4: a redial under the free name takes over its log, and the index goes on.
    const third = await openFake(hub.attachUrl);
    third.send(helloFrame("shop", "runtime_4"));
    await untilAttached(client, "shop");
    third.send(eventFrame(1));
    await eventually(
      () => lastIndexOf("shop"),
      (index) => index === 7
    );

    // shop-2 answers one state read, and answers the next only after it timed out.
    const answered = run(hub.reads.readState({ runtime: "shop-2" }));
    const entry = { node: "Desk", keyText: "", incarnation: 1, state: "Ready" };
    second.send({
      _tag: "SnapshotAnswer",
      requestId: await requestOf(second, 0),
      entries: [entry],
    });
    expect(await answered).toStrictEqual({ instances: [entry] });
    const late = await run(Effect.flip(hub.reads.readState({ runtime: "shop-2" })));
    expect(late._tag).toBe("AnswerTimedOut");
    const lateAnswer = {
      _tag: "SnapshotAnswer",
      requestId: await requestOf(second, 1),
      entries: [],
    };
    second.send(lateAnswer);
    await sawRecord(
      (each) => each._tag === "Received" && each.frame === JSON.stringify(lateAnswer)
    );

    // Connection 5: opened and closed with no frame.
    const silent = await openFake(hub.attachUrl);
    await silent.close();
    await sawRecord((each) => each._tag === "Closed" && each.connection === 5);

    await second.close();
    await third.close();
    await untilAttached(client, "shop", false);
    await untilAttached(client, "shop-2", false);

    const listed = await runtimes(client);
    expect(listed.map((each) => each.runtime)).toStrictEqual(["shop", "shop-2"]);
    expect(listed[0]?.runtimeId).toBe("runtime_4");
    expect(await lastIndexOf("shop")).toBe(7);
    expect(before).toHaveLength(records.length);

    before.push(logAnswers(hub.reads));
    for (let count = 0; count <= records.length; count += 1) {
      const rebuilt = makeHub({ ringSize: 3, answerTimeout: Duration.zero });
      for (const each of records.slice(0, count)) {
        rebuilt.apply(each);
      }
      expect({ count, answers: JSON.parse(logAnswers(localReads(rebuilt))) }).toStrictEqual({
        count,
        answers: JSON.parse(before[count] ?? "null"),
      });
    }
    expect(JSON.parse(logAnswers(rebuild(records, 3)))).toStrictEqual(
      JSON.parse(before.at(-1) ?? "null")
    );
  });
});
