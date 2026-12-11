import { afterEach, expect, test } from "bun:test";
import * as Frond from "@frondruntime/core";
import { attachLayer, attachRuntime } from "@frondruntime/devtools";
import { Effect, Fiber } from "effect";
import { HubServerNode } from "../src/nodes/hubServer.ts";

const HOST = "127.0.0.1";

let nextPort = 7900 + Math.floor(Math.random() * 400);

const teardown: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (teardown.length > 0) {
    await teardown.pop()?.();
  }
});

type Spec = Frond.NodeSpec<{
  readonly mode: "async";
  readonly key: Frond.Key.Singleton;
  readonly result: number;
}>;

class Counter extends Frond.NodeBase<Spec> {
  static readonly spec = Frond.serviceSpec.async<Spec>({
    tag: Frond.tag("hub-test/counter"),
    key: () => Frond.Key.singleton(),
    acquire: Frond.Driver.Acquire(() => 1),
  });
}

interface ToolAnswer {
  readonly isError?: boolean;
  readonly structuredContent?: {
    readonly records?: ReadonlyArray<{ readonly workId: number }>;
    readonly nodes?: ReadonlyArray<{ readonly nodeId: string }>;
    readonly runtimes?: ReadonlyArray<{ readonly name: string }>;
  };
}

/**
 * Every unit test of a tool stops at the value the handler returns. What an agent gets is that
 * value after a socket, the hub's decode, the tool's encode, and MCP's own JSON check, and a
 * record a unit test builds by hand never meets the last two.
 */
test("every tool answers an attached app over MCP", async () => {
  nextPort += 1;
  const port = nextPort;
  const hub = Frond.createRuntime({ development: true, eventBufferSize: 512 });
  await hub.submit({ _tag: "RuntimeStart" });
  const server = hub.client.node(HubServerNode, {
    host: HOST,
    port,
    selfInstanceId: crypto.randomUUID(),
  });
  const { attachUrl } = (await server.ensureReadyNode()).result;

  teardown.push(async () => {
    await server.releaseResources("test teardown");
    await hub.submit({ _tag: "RuntimeStop", reason: "test teardown" });
  });

  const app = Frond.createRuntime({ development: true, eventBufferSize: 512 });
  await app.submit({ _tag: "RuntimeStart" });
  const attachment = Effect.runFork(
    attachRuntime({ runtime: app, attachUrl, name: "app", platform: "bun" }).pipe(
      Effect.scoped,
      Effect.provide(attachLayer(attachUrl))
    )
  );

  teardown.push(async () => {
    await Effect.runPromise(Fiber.interrupt(attachment));
    await app.submit({ _tag: "RuntimeStop", reason: "test teardown" });
  });

  await app.client.node(Counter, Frond.Args.none).ensureReady();

  let session: string | undefined;
  let id = 0;
  const call = async (method: string, params: unknown): Promise<unknown> => {
    id += 1;
    const response = await fetch(`http://${HOST}:${port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session === undefined ? {} : { "mcp-session-id": session }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    session = response.headers.get("mcp-session-id") ?? session;
    const body = (await response.json()) as { readonly result: unknown };

    return body.result;
  };
  const tool = async (name: string, args: object): Promise<ToolAnswer> =>
    (await call("tools/call", { name, arguments: args })) as ToolAnswer;

  await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hub-test", version: "0" },
  });

  const deadline = Date.now() + 5000;
  let events = await tool("frond_read_events", {});

  while ((events.structuredContent?.records ?? []).length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    events = await tool("frond_read_events", {});
  }

  expect(events.isError).toBe(false);

  const first = events.structuredContent?.records?.[0];

  expect(first).toBeDefined();

  const work = await tool("frond_read_work", { workId: first?.workId });
  const state = await tool("frond_read_state", {});
  const runtimes = await tool("frond_list_runtimes", {});

  expect(work.isError).toBe(false);
  expect(work.structuredContent?.records?.length).toBeGreaterThan(0);
  expect(work.structuredContent?.records?.every((record) => record.workId === first?.workId)).toBe(
    true
  );
  expect(state.isError).toBe(false);
  expect(state.structuredContent?.nodes?.some((node) => node.nodeId.startsWith("hub-test/"))).toBe(
    true
  );
  expect(runtimes.isError).toBe(false);
  expect(runtimes.structuredContent?.runtimes?.map((runtime) => runtime.name)).toEqual(["app"]);
});
