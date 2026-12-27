// What the hub tests share: a hub started in this process on a free port, a client that calls its
// four reads through a follower of it, the `frond-hub` bin spawned with its arguments and an MCP
// client that speaks newline-delimited JSON-RPC on its stdin and stdout, and a fake attachment
// that speaks the protocol by hand on a raw WebSocket, for frames a real attachment never sends.
import { fileURLToPath } from "node:url";
import type { Protocol } from "@frondruntime/devtools";
import { Cause, Effect, Exit, Scope } from "effect";
import { follow, type HubReads, type Started, type StartOptions } from "../src/index";
import { own } from "../src/server";

/** Runs an Effect to its value. */
export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** A hub running in a scope of its own. */
export interface TestHub extends Started {
  /** The hub's http origin, `http://127.0.0.1:<port>`. */
  readonly base: string;
  /** The hub's own reads, answered in this process with no follower between. */
  readonly reads: HubReads;
  /** Stops the hub. */
  readonly stop: () => Promise<void>;
}

/** Starts a hub on a free port. */
export const startHub = async (options: StartOptions = {}): Promise<TestHub> => {
  const scope = await run(Scope.make());
  const { started, reads } = await run(Scope.provide(scope)(own({ port: 0, ...options })));
  return {
    ...started,
    reads,
    base: `http://127.0.0.1:${started.port}`,
    stop: () => run(Scope.close(scope, Exit.void)),
  };
};

/** A tool's answer: its structured value, or the failure it returned. */
export type Answer =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly failure: { readonly _tag: string; readonly message: string } };

/** Something that calls the hub's tools by name: the reads themselves, or an MCP server. */
export interface TestClient {
  /** Calls a tool by name and answers what it returned. */
  readonly call: (name: string, input?: Record<string, unknown>) => Promise<Answer>;
}

type Failure = { readonly _tag: string; readonly message: string };

const answerOf = async (read: Effect.Effect<unknown, Failure>): Promise<Answer> => {
  const exit = await Effect.runPromiseExit(read);
  if (Exit.isSuccess(exit)) {
    return { ok: true, value: exit.value as Record<string, unknown> };
  }
  const failure = Cause.squash(exit.cause) as Failure;
  return { ok: false, failure: { ...failure, _tag: failure._tag, message: failure.message } };
};

/** Calls each tool's read on `reads` directly, with the tool's own input. */
export const readsClient = (reads: HubReads): TestClient => ({
  call: (name, input = {}) => {
    const runtime = String(input["runtime"]);
    switch (name) {
      case "list_runtimes":
        return answerOf(reads.listRuntimes());
      case "read_state":
        return answerOf(reads.readState({ runtime }));
      case "read_node":
        return answerOf(
          reads.readNode({
            runtime,
            node: String(input["node"]),
            keyText: String(input["keyText"]),
            sorus: input["sorus"] === "deep" ? "deep" : "values",
          })
        );
      case "read_events":
      case "read_timeline":
        return answerOf(reads.readEvents({ runtime, ...input }));
      case "read_sorus_snapshot":
        return answerOf(reads.readSorus({ runtime }));
      case "search_log":
        return answerOf(reads.searchLog({ runtime, ...input }));
      case "list_actions":
        return answerOf(reads.listActions({ runtime }));
      case "evict":
      case "retry":
      case "invalidate":
      case "refresh":
      case "call_operation":
      case "open_node":
      case "run_workflow": {
        const { runtime: _runtime, runtimeId, ...fields } = input;
        const tags = {
          evict: "Evict",
          retry: "Retry",
          invalidate: "Invalidate",
          refresh: "Refresh",
          call_operation: "Call",
          open_node: "OpenNode",
          run_workflow: "RunWorkflow",
        } as const;
        const action = { _tag: tags[name], ...fields } as unknown as Protocol.Action;
        return answerOf(reads.act({ runtime, runtimeId: String(runtimeId), action }));
      }
      default:
        throw new Error(`the hub has no tool named ${name}`);
    }
  },
});

/** A client of the hub at `readUrl` that reads through a follower of it, as a second bin does. */
export const followerOf = async (readUrl: string): Promise<TestClient> =>
  readsClient(await run(follow(readUrl)));

/** Answers the value of a tool call that must succeed. */
export const successOf = (answer: Answer): Record<string, unknown> => {
  if (!answer.ok) {
    throw new Error(`the tool failed: ${JSON.stringify(answer.failure)}`);
  }
  return answer.value;
};

/** Answers the tag of a tool call that must fail. */
export const failureOf = (answer: Answer): string => {
  if (answer.ok) {
    throw new Error(`the tool succeeded: ${JSON.stringify(answer.value)}`);
  }
  return answer.failure._tag;
};

/**
 * Calls `probe` until `done` holds for its answer, and answers that. The hub sends no signal when
 * a frame lands, so a test reads it back, a few milliseconds apart, at most 200 times.
 */
export const eventually = async <A>(
  probe: () => Promise<A>,
  done: (value: A) => boolean
): Promise<A> => {
  let last = await probe();
  for (let attempt = 0; attempt < 200 && !done(last); attempt += 1) {
    await run(Effect.sleep("10 millis"));
    last = await probe();
  }
  if (!done(last)) {
    throw new Error(`the condition never held; the last answer was ${JSON.stringify(last)}`);
  }
  return last;
};

/** A raw WebSocket on the hub's attach url, speaking the protocol by hand. */
export interface FakeAttachment {
  /** Sends one message as a JSON text frame. */
  readonly send: (message: unknown) => void;
  /** The text frames the hub sent, as they arrive. */
  readonly received: Array<string>;
  /** Settles with the close code once the socket closed, from either side. */
  readonly closed: Promise<number>;
  readonly close: () => Promise<number>;
}

/** Opens a raw WebSocket to `url`, with `headers`, and waits for it to open. */
export const openFake = async (
  url: string,
  headers: Record<string, string> = {}
): Promise<FakeAttachment> => {
  const socket = new WebSocket(url, { headers });
  const received: Array<string> = [];
  socket.addEventListener("message", (event) => {
    received.push(String(event.data));
  });
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener("close", (event) => resolve(event.code));
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error(`the dial to ${url} failed`)));
  });
  return {
    send: (message) => socket.send(JSON.stringify(message)),
    received,
    closed,
    close: () => {
      socket.close();
      return closed;
    },
  };
};

/**
 * A minimal event of tag `tag` and place `seq`, as the attachment forwards one; `fields`, when
 * given, replaces the node's ids it carries otherwise.
 */
export const eventFrame = (
  seq: number,
  tag = "AcquireStarted",
  dropped = 0,
  fields: Record<string, unknown> = { node: "Desk", keyText: "", incarnation: 1 }
) => ({
  _tag: "Event",
  event: { ...fields, _tag: tag, seq, at: 1_700_000_000_000 + seq },
  dropped,
});

const mainPath = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** One tool as `tools/list` describes it. */
export interface ListedTool {
  readonly name: string;
  readonly annotations?: Record<string, unknown>;
}

/** A `frond-hub` process, with an MCP client on its stdin and stdout. */
export interface HubProcess extends TestClient {
  /** The role it took, from its stderr line. */
  readonly role: "owner" | "follower" | "replay";
  /** The port it owns or follows; 0 for a replay, which binds none. */
  readonly port: number;
  /** Its attach url; empty for a replay. */
  readonly attachUrl: string;
  /** Everything it wrote to stderr so far. */
  readonly stderr: () => string;
  /** The tools `tools/list` answered after the initialization. */
  readonly tools: ReadonlyArray<ListedTool>;
  /** Every line it wrote to stdout so far. */
  readonly stdout: ReadonlyArray<string>;
  /** Ends its stdin, as an agent does when its session ends. */
  readonly closeStdin: () => Promise<void>;
  /** Kills it and waits for it to exit. */
  readonly kill: () => Promise<number>;
  /** Settles with its exit code once it exited. */
  readonly exited: Promise<number>;
}

const stderrLine =
  /^frond-hub: (?:(owner|follower), attach (ws:\/\/127\.0\.0\.1:(\d+)\/attach)|(replay) of .+)$/m;

/**
 * Spawns the bin with `args`, waits for its role line on stderr, initializes an MCP session on its
 * stdio and lists its tools. Rejects, with what it wrote to stderr, when it exits before the line.
 */
export const spawnHub = async (args: ReadonlyArray<string>): Promise<HubProcess> => {
  const child = Bun.spawn([process.execPath, "--conditions=source", mainPath, ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout: Array<string> = [];
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  const pump = async () => {
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of child.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      let end = buffered.indexOf("\n");
      while (end !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        stdout.push(line);
        const message = JSON.parse(line) as Record<string, unknown>;
        pending.get(Number(message["id"]))?.(message);
        end = buffered.indexOf("\n");
      }
    }
    if (buffered !== "") {
      stdout.push(buffered);
    }
  };
  void pump();
  let stderr = "";
  // Stderr is read to its end, so `stderr()` holds what came after the role line too.
  const announced = new Promise<RegExpExecArray>((resolve, reject) => {
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of child.stderr) {
        stderr += decoder.decode(chunk, { stream: true });
        const match = stderrLine.exec(stderr);
        if (match !== null) {
          resolve(match);
        }
      }
      reject(new Error(`frond-hub exited without its stderr line; it wrote ${stderr}`));
    })();
  });
  const kill = () => {
    child.kill();
    return child.exited;
  };
  const [, role, attachUrl, bound, replay] = await announced.catch(async (error: unknown) => {
    await kill();
    throw error;
  });

  let ids = 0;
  const send = (message: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stdin.flush();
  };
  const request = (method: string, params: Record<string, unknown>) => {
    ids += 1;
    const id = ids;
    const answer = new Promise<Record<string, unknown>>((resolve) => pending.set(id, resolve));
    send({ id, method, params });
    return answer.then((message) => {
      if (message["error"] !== undefined) {
        throw new Error(`${method} failed: ${JSON.stringify(message["error"])}`);
      }
      return message["result"] as Record<string, unknown>;
    });
  };
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hub-test", version: "0.0.0" },
  });
  send({ method: "notifications/initialized" });
  const listed = await request("tools/list", {});
  const call = async (name: string, input: Record<string, unknown> = {}): Promise<Answer> => {
    const result = await request("tools/call", { name, arguments: input });
    if (result["isError"] === true) {
      const [first] = result["content"] as ReadonlyArray<{ type: string; text: string }>;
      if (first?.type !== "text") {
        throw new Error(`the tool ${name} failed with no text: ${JSON.stringify(result)}`);
      }
      return { ok: false, failure: JSON.parse(first.text) };
    }
    return { ok: true, value: (result["structuredContent"] ?? {}) as Record<string, unknown> };
  };
  return {
    role: replay !== undefined ? "replay" : role === "owner" ? "owner" : "follower",
    port: Number(bound ?? 0),
    attachUrl: attachUrl ?? "",
    stderr: () => stderr,
    tools: listed["tools"] as ReadonlyArray<ListedTool>,
    stdout,
    call,
    closeStdin: async () => {
      await child.stdin.end();
    },
    kill,
    exited: child.exited,
  };
};
