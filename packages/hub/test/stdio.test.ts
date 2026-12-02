// The `frond-hub` bin as an agent runs it: spawned with MCP on its stdin and stdout, the first
// process on a port owning it and a later one following the first.
import { afterEach, describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import {
  type Attachment,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
} from "@frondruntime/devtools";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";
import {
  type Answer,
  eventually,
  failureOf,
  type HubProcess,
  run,
  spawnHub,
  successOf,
  type TestClient,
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
  }
) {}

// A spawned process takes a few hundred milliseconds to start, so each test gets more than 5 s.
const spawnTimeout = 20_000;

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const spawned = async (port: number): Promise<HubProcess> => {
  const hub = await spawnHub(port);
  cleanups.push(hub.kill);
  return hub;
};

const attachedTo = async (attachUrl: string) => {
  const runtime: TestRuntime = await run(Testing.start());
  cleanups.push(() => run(runtime.stop));
  const attachment: Attachment = attachDevtools(runtime, {
    url: attachUrl,
    name: "shop",
    realm: runtime.realm,
    reconnectDelay: "10 millis",
  });
  cleanups.push(attachment.close);
  return { runtime, attachment };
};

const isAttached = async (client: TestClient, attached = true) => {
  const { runtimes } = successOf(await client.call("list_runtimes")) as {
    runtimes: ReadonlyArray<{ runtime: string; attached: boolean }>;
  };
  return runtimes.some((each) => each.runtime === "shop" && each.attached === attached);
};

const untilAttached = (client: TestClient, attached = true) =>
  eventually(
    () => isAttached(client, attached),
    (done) => done
  );

const seqsOf = (answer: Answer) =>
  (successOf(answer)["events"] as ReadonlyArray<{ readonly seq: number }>).map(
    (event) => event.seq
  );

/** Every line the process wrote to stdout is a JSON-RPC message: no log line leaked there. */
const expectOnlyJsonRpc = (hub: HubProcess) => {
  expect(hub.stdout.length).toBeGreaterThan(0);
  for (const line of hub.stdout) {
    expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
  }
};

describe("frond-hub over stdio", () => {
  test(
    "lists seven read-only tools and five write tools, and writes nothing but JSON-RPC to stdout",
    async () => {
      const hub = await spawned(0);
      expect(hub.role).toBe("owner");
      const reads = [
        "list_runtimes",
        "read_events",
        "read_node",
        "read_sorus_snapshot",
        "read_state",
        "read_timeline",
        "search_log",
      ];
      const writes = ["call_operation", "evict", "invalidate", "refresh", "retry"];
      expect(hub.tools.map((tool) => tool.name).sort()).toStrictEqual([...reads, ...writes].sort());
      for (const tool of hub.tools) {
        const read = reads.includes(tool.name);
        expect(tool.annotations).toMatchObject({
          readOnlyHint: read,
          destructiveHint: !read,
          idempotentHint: read,
          openWorldHint: !read,
        });
      }
      expect(failureOf(await hub.call("read_state", { runtime: "nowhere" }))).toBe(
        "RuntimeNotFound"
      );
      expectOnlyJsonRpc(hub);
    },
    spawnTimeout
  );

  test(
    "an owner answers the five reads of a runtime attached to it",
    async () => {
      const hub = await spawned(0);
      const { runtime } = await attachedTo(hub.attachUrl);
      await untilAttached(hub);
      await run(runtime.handle(Desk).read);

      expect(successOf(await hub.call("read_state", { runtime: "shop" }))).toStrictEqual({
        instances: [
          {
            node: "Desk",
            instance: 1,
            identity: "",
            incarnation: 1,
            state: "Ready",
            busy: false,
            landedAt: expect.any(Number),
            validity: { _tag: "Current" },
            dependencies: [],
          },
        ],
      });
      const desk = successOf(await hub.call("read_node", { runtime: "shop", instance: 1 }));
      expect(desk).toMatchObject({ node: "Desk", value: { seats: 4, token: "<redacted>" } });
      expect(JSON.stringify(desk)).not.toContain("desk-secret");

      const all = await eventually(
        async () => seqsOf(await hub.call("read_events", { runtime: "shop" })),
        (seqs) => seqs.length >= 2
      );
      expect(seqsOf(await hub.call("read_events", { runtime: "shop", limit: 1 }))).toStrictEqual(
        all.slice(-1)
      );
      // Polling from the index a read answered finds nothing new while nothing happened.
      const read = successOf(await hub.call("read_events", { runtime: "shop" }));
      expect(
        seqsOf(await hub.call("read_events", { runtime: "shop", afterIndex: read["lastIndex"] }))
      ).toStrictEqual([]);
      expect(
        seqsOf(await hub.call("read_events", { runtime: "shop", tag: "AcquireEnded" }))
      ).toStrictEqual(all.slice(1, 2));
      expect(
        seqsOf(await hub.call("read_timeline", { runtime: "shop", instance: 1, incarnation: 1 }))
      ).toStrictEqual(all);
      expectOnlyJsonRpc(hub);
    },
    spawnTimeout
  );

  test(
    "a second process on the port follows the first and answers what the first answers",
    async () => {
      const owner = await spawned(0);
      const follower = await spawned(owner.port);
      expect(follower.role).toBe("follower");
      expect(follower.attachUrl).toBe(owner.attachUrl);
      const { runtime, attachment } = await attachedTo(owner.attachUrl);
      await untilAttached(follower);
      await run(runtime.handle(Desk).read);
      await eventually(
        async () => seqsOf(await owner.call("read_events", { runtime: "shop" })),
        (seqs) => seqs.length >= 2
      );

      for (const [name, input] of [
        ["list_runtimes", {}],
        ["read_state", { runtime: "shop" }],
        ["read_node", { runtime: "shop", instance: 1 }],
        ["read_events", { runtime: "shop", limit: 1 }],
        ["read_events", { runtime: "shop", afterIndex: 1 }],
        ["read_events", { runtime: "shop", tag: "AcquireStarted", node: "Desk" }],
        ["read_timeline", { runtime: "shop", instance: 1, incarnation: 1, job: 1 }],
        ["read_state", { runtime: "nowhere" }],
        ["read_node", { runtime: "shop", instance: 9 }],
      ] as const) {
        expect(await follower.call(name, input)).toStrictEqual(await owner.call(name, input));
      }
      expect(failureOf(await follower.call("read_node", { runtime: "shop", instance: 9 }))).toBe(
        "NodeNotFound"
      );

      await attachment.close();
      await untilAttached(follower, false);
      expect(failureOf(await follower.call("read_state", { runtime: "shop" }))).toBe(
        "RuntimeDetached"
      );
      expectOnlyJsonRpc(follower);
    },
    spawnTimeout
  );

  test(
    "a follower whose owner was killed answers HubUnreachable",
    async () => {
      const owner = await spawned(0);
      const follower = await spawned(owner.port);
      expect(successOf(await follower.call("list_runtimes"))).toStrictEqual({
        ringSize: 10_000,
        runtimes: [],
      });
      await owner.kill();
      const answer = await follower.call("list_runtimes");
      expect(failureOf(answer)).toBe("HubUnreachable");
      expect(answer.ok ? "" : answer.failure.message).toContain("Restart");
    },
    spawnTimeout
  );

  test(
    "a process on a port another program holds starts and answers HubAnswerUnreadable",
    async () => {
      const other = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("not a hub"),
      });
      cleanups.push(() => other.stop(true));
      const follower = await spawned(other.port ?? 0);
      expect(follower.role).toBe("follower");
      for (const [name, input] of [
        ["list_runtimes", {}],
        ["read_state", { runtime: "shop" }],
        ["read_node", { runtime: "shop", instance: 1 }],
        ["read_events", { runtime: "shop" }],
      ] as const) {
        const answer = await follower.call(name, input);
        expect(failureOf(answer)).toBe("HubAnswerUnreadable");
        expect(answer.ok ? "" : answer.failure.message).toContain("--port");
      }
    },
    spawnTimeout
  );

  test(
    "exits when its stdin closes, owner or follower",
    async () => {
      const owner = await spawned(0);
      const follower = await spawned(owner.port);
      await follower.closeStdin();
      expect(await follower.exited).toBe(0);
      await owner.closeStdin();
      expect(await owner.exited).toBe(0);
    },
    spawnTimeout
  );

  test(
    "exits at once when its stdin closes while an app is attached",
    async () => {
      const hub = await spawned(0);
      await attachedTo(hub.attachUrl);
      await untilAttached(hub);
      const began = Date.now();
      await hub.closeStdin();
      expect(await hub.exited).toBe(0);
      expect(Date.now() - began).toBeLessThan(1000);
    },
    spawnTimeout
  );
});
