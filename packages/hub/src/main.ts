#!/usr/bin/env bun
// The `frond-hub` bin, which an agent's MCP client launches as a command: it serves MCP on its
// stdin and stdout until stdin closes or the process is signaled. The first process on a port owns
// it, holding the hub and taking attachments; a later one finds it taken and follows the first.
// Its one flag is `--port <n>`, where 0 takes any free port, and it writes one line, its role and
// attach url, to stderr. The package's bin is the built `dist/main.js`, which reads the other
// packages' builds; in the workspace, run this source with `bun --conditions=source`.
import { BunRuntime, BunStdio } from "@effect/platform-bun";
import { Protocol } from "@frondruntime/devtools";
import { Cause, Effect, Exit, Layer, Logger, Runtime } from "effect";
import { follow } from "./follower";
import { own, urlsOf } from "./server";
import { mcpServer } from "./tools";

// Reads `--port <n>` or `--port=<n>` by hand, so the bin needs no command-line framework.
const portOf = (args: ReadonlyArray<string>): number | undefined => {
  let port: number | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const text = arg === "--port" ? args[++index] : arg.startsWith("--port=") ? arg.slice(7) : "";
    if (text === "") {
      throw new RangeError(`unknown argument ${arg}; the only flag is --port <n>`);
    }
    port = text === undefined ? Number.NaN : Number(text);
  }
  return port;
};

const program = Effect.gen(function* () {
  const port = yield* Effect.sync(() => portOf(process.argv.slice(2)) ?? Protocol.defaultPort);
  const role = yield* own({ port }).pipe(
    Effect.map(({ started, reads }) => ({ name: "owner", started, reads })),
    Effect.catchTag("PortTaken", () => {
      const started = urlsOf(port);
      return Effect.map(follow(started.readUrl), (reads) => ({ name: "follower", started, reads }));
    })
  );
  // The MCP server ends this fiber once stdin closes, which closes the scope and the hub with it.
  yield* Layer.build(mcpServer(role.reads).pipe(Layer.provide(BunStdio.layer)));
  yield* Effect.sync(() =>
    process.stderr.write(`frond-hub: ${role.name}, attach ${role.started.attachUrl}\n`)
  );
  return yield* Effect.never;
});

// Stdout carries MCP frames alone, so every log line, a failure of the run included, goes to
// stderr; the run reports its own failure because `runMain` would log it outside this setting.
// Stdin closing and a signal both end the run by interrupting it, the normal end, so exit 0.
BunRuntime.runMain(
  program.pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(cause)
    ),
    Effect.scoped,
    Effect.provideService(Logger.LogToStderr, true)
  ),
  {
    disableErrorReporting: true,
    teardown: (exit, onExit) =>
      Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
        ? Runtime.defaultTeardown(exit, onExit)
        : onExit(0),
  }
);
