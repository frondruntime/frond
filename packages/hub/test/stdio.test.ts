// The `frond-hub` bin as an agent runs it: spawned with MCP on its stdin and stdout, the first
// process on a port owning it and a later one following the first, and a replay of a recording.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import {
  type Attachment,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
} from "@frondruntime/devtools";
import { Box } from "@frondruntime/sorus";
import { Effect, Schema } from "effect";
import { Observed } from "../src/hub";
import {
  type Answer,
  eventually,
  failureOf,
  type HubProcess,
  openFake,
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

const spawnedWith = async (args: ReadonlyArray<string>): Promise<HubProcess> => {
  const hub = await spawnHub(args);
  cleanups.push(hub.kill);
  return hub;
};

const spawned = (port: number): Promise<HubProcess> => spawnedWith(["--port", String(port)]);

// A directory of its own for the test's files, removed after it.
const scratch = (): string => {
  const directory = mkdtempSync(join(tmpdir(), "frond-hub-stdio-"));
  cleanups.push(async () => rmSync(directory, { recursive: true, force: true }));
  return directory;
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

const untilAttached = (client: TestClient, attached = true, runtime = "shop") =>
  eventually(
    async () => {
      const { runtimes } = successOf(await client.call("list_runtimes")) as {
        runtimes: ReadonlyArray<{ runtime: string; attached: boolean }>;
      };
      return runtimes.some((each) => each.runtime === runtime && each.attached === attached);
    },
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
    "lists eight read-only tools and seven write tools, and writes nothing but JSON-RPC to stdout",
    async () => {
      const hub = await spawned(0);
      expect(hub.role).toBe("owner");
      const reads = [
        "list_actions",
        "list_runtimes",
        "read_events",
        "read_node",
        "read_sorus_snapshot",
        "read_state",
        "read_timeline",
        "search_log",
      ];
      const writes = [
        "call_operation",
        "evict",
        "invalidate",
        "open_node",
        "refresh",
        "retry",
        "run_workflow",
      ];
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
            keyText: "",
            incarnation: 1,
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
        await hub.call("read_node", { runtime: "shop", node: "Desk", keyText: "" })
      );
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
        seqsOf(
          await hub.call("read_timeline", {
            runtime: "shop",
            node: "Desk",
            keyText: "",
            incarnation: 1,
          })
        )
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
        ["read_node", { runtime: "shop", node: "Desk", keyText: "" }],
        ["read_events", { runtime: "shop", limit: 1 }],
        ["read_events", { runtime: "shop", afterIndex: 1 }],
        ["read_events", { runtime: "shop", tag: "AcquireStarted", node: "Desk" }],
        ["read_timeline", { runtime: "shop", node: "Desk", keyText: "", incarnation: 1, job: 1 }],
        ["read_state", { runtime: "nowhere" }],
        ["read_node", { runtime: "shop", node: "Nowhere", keyText: "" }],
      ] as const) {
        expect(await follower.call(name, input)).toStrictEqual(await owner.call(name, input));
      }
      expect(
        failureOf(
          await follower.call("read_node", { runtime: "shop", node: "Nowhere", keyText: "" })
        )
      ).toBe("NodeNotFound");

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
        ["read_node", { runtime: "shop", node: "Desk", keyText: "" }],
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

  test(
    "--record writes the owner's session, a follower given the same file leaves it whole, and --replay serves it again",
    async () => {
      const file = join(scratch(), "session.jsonl");
      const owner = await spawnedWith(["--port", "0", "--record", file]);
      expect(owner.role).toBe("owner");

      const { runtime, attachment } = await attachedTo(owner.attachUrl);
      await untilAttached(owner);
      await run(runtime.handle(Desk).read);
      await eventually(
        async () => seqsOf(await owner.call("read_events", { runtime: "shop" })),
        (seqs) => seqs.length >= 2
      );
      // The follower starts once the owner has written frames, so a follower that emptied the
      // file would lose them.
      const written = readFileSync(file, "utf8");
      expect(written).toContain("shop");
      const follower = await spawnedWith(["--port", String(owner.port), "--record", file]);
      expect(follower.role).toBe("follower");
      expect(follower.stderr()).toContain("frond-hub: not recording: only the owner sees frames");
      expect(readFileSync(file, "utf8").startsWith(written)).toBe(true);
      await attachment.close();
      await untilAttached(owner, false);
      // An attachment still open when the owner stops, so the recording ends with its close.
      const raw = await openFake(owner.attachUrl);
      cleanups.push(raw.close);
      raw.send({
        _tag: "Hello",
        version: 2,
        name: "raw",
        runtimeId: "runtime_raw",
        values: "full",
        actions: [],
      });
      await untilAttached(owner, true, "raw");

      const calls = [
        ["read_events", { runtime: "shop" }],
        ["read_events", { runtime: "shop", limit: 1 }],
        ["read_events", { runtime: "shop", tag: "AcquireEnded" }],
        ["read_timeline", { runtime: "shop", node: "Desk", keyText: "" }],
        ["search_log", { runtime: "shop" }],
      ] as const;
      const listed = successOf(await owner.call("list_runtimes")) as {
        readonly runtimes: ReadonlyArray<Record<string, unknown>>;
      };
      const answers: Array<Answer> = [];
      for (const [name, input] of calls) {
        answers.push(await owner.call(name, input));
      }

      await follower.closeStdin();
      expect(await follower.exited).toBe(0);
      await owner.closeStdin();
      expect(await owner.exited).toBe(0);

      const lines = readFileSync(file, "utf8").split("\n");
      expect(lines.pop()).toBe("");
      expect(JSON.parse(lines[0] ?? "")).toStrictEqual({
        _tag: "Recording",
        format: 1,
        protocol: 2,
        ringSize: 10_000,
      });
      const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Observed));
      const observed = lines.slice(1).map((each) => decode(each));
      const rawConnection = observed.find(
        (each) => each._tag === "Received" && each.frame.includes("runtime_raw")
      )?.connection;
      expect(observed.at(-1)).toMatchObject({ _tag: "Closed", connection: rawConnection });

      const replay = await spawnedWith(["--replay", file]);
      expect(replay.role).toBe("replay");
      expect(successOf(await replay.call("list_runtimes"))).toStrictEqual({
        ...listed,
        runtimes: listed.runtimes.map((each) => ({ ...each, attached: false })),
      });
      for (const [index, [name, input]] of calls.entries()) {
        expect(await replay.call(name, input)).toStrictEqual(answers[index] as Answer);
      }
      expect(failureOf(await replay.call("read_state", { runtime: "shop" }))).toBe(
        "RuntimeDetached"
      );
      expect(failureOf(await replay.call("read_state", { runtime: "nowhere" }))).toBe(
        "RuntimeNotFound"
      );
      expectOnlyJsonRpc(replay);
      await replay.closeStdin();
      expect(await replay.exited).toBe(0);
    },
    spawnTimeout
  );

  test(
    "refuses flags that do not go together, and a file that is not a recording",
    async () => {
      const directory = scratch();
      const notes = join(directory, "notes.txt");
      writeFileSync(notes, "not a recording\n");
      const missing = join(directory, "missing.jsonl");
      for (const [args, reason] of [
        [["--replay", notes, "--port", "0"], "takes no --port or --record"],
        [
          ["--replay", notes, "--record", join(directory, "again.jsonl")],
          "takes no --port or --record",
        ],
        [["--record"], "--record needs a value"],
        [["--bogus"], "unknown argument --bogus"],
        [["--replay", missing], missing],
        [["--replay", notes], "Line 1"],
      ] as const) {
        const failure = await spawnHub(args).then(
          (hub) => {
            cleanups.push(hub.kill);
            return `it started as ${hub.role}`;
          },
          (error: unknown) => String(error)
        );
        expect(failure).toContain("exited without its stderr line");
        expect(failure).toContain(reason);
      }
    },
    spawnTimeout
  );
});
