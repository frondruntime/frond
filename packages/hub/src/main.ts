#!/usr/bin/env bun
// The `frond-hub` bin, which an agent's MCP client launches as a command: it serves MCP on its
// stdin and stdout until stdin closes or the process is signaled. The first process on a port owns
// it, holding the hub and taking attachments; a later one finds it taken and follows the first.
// Its flags are `--port <n>`, where 0 takes any free port; `--record <file>`, which has the owner
// write its session to the file, and a follower leave it alone; and `--replay <file>`, which takes
// neither of the others and makes a third role: a replay binds no port and serves the log a
// recording rebuilds. It writes its role to stderr, with its attach url for an owner or a
// follower, or `replay of <file>`. The package's bin is the built `dist/main.js`, which reads the
// other packages' builds; in the workspace, run this source with `bun --conditions=source`.
import { readFileSync } from "node:fs";
import { BunRuntime, BunStdio } from "@effect/platform-bun";
import { Protocol } from "@frondruntime/devtools";
import { Cause, Effect, Exit, Layer, Logger, Runtime } from "effect";
import { follow } from "./follower";
import type { HubReads } from "./reads";
import { RecordingUnreadable, recorder, replay } from "./recording";
import { defaultRingSize, own, urlsOf } from "./server";
import { mcpServer } from "./tools";

const flagNames = ["--port", "--record", "--replay"] as const;

// Reads each flag as `--flag <value>` or `--flag=<value>` by hand, so the bin needs no
// command-line framework.
const flagsOf = (args: ReadonlyArray<string>) => {
  const values = new Map<(typeof flagNames)[number], string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const flag = flagNames.find((name) => arg === name || arg.startsWith(`${name}=`));
    if (flag === undefined) {
      throw new RangeError(
        `unknown argument ${arg}; the flags are --port <n>, --record <file> and --replay <file>`
      );
    }
    const value = arg === flag ? args[++index] : arg.slice(flag.length + 1);
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new RangeError(`${flag} needs a value`);
    }
    values.set(flag, value);
  }
  const port = values.get("--port");
  const record = values.get("--record");
  const replayed = values.get("--replay");
  if (replayed !== undefined && (port !== undefined || record !== undefined)) {
    throw new RangeError(
      "--replay <file> takes no --port or --record: a replay binds no port and records nothing"
    );
  }
  return { port: port === undefined ? undefined : Number(port), record, replayed };
};

// Serves MCP from `reads` and says the process's role on stderr once it does.
const serve = (reads: HubReads, role: string) =>
  Effect.gen(function* () {
    // The MCP server ends this fiber once stdin closes, which closes the scope and the hub with it.
    yield* Layer.build(mcpServer(reads).pipe(Layer.provide(BunStdio.layer)));
    yield* Effect.sync(() => process.stderr.write(role));
    return yield* Effect.never;
  });

// Serves a recording's log, binding no port, so a live session never finds it on its port.
const replayOf = (file: string) =>
  Effect.try({
    try: () => readFileSync(file),
    catch: (cause) =>
      new RecordingUnreadable({
        message: `Could not read the recording ${file}: ${String(cause)}`,
      }),
  }).pipe(
    Effect.flatMap(replay),
    Effect.flatMap((reads) => serve(reads, `frond-hub: replay of ${file}\n`))
  );

const program = Effect.gen(function* () {
  const flags = yield* Effect.sync(() => flagsOf(process.argv.slice(2)));
  if (flags.replayed !== undefined) {
    return yield* replayOf(flags.replayed);
  }
  const port = flags.port ?? Protocol.defaultPort;
  const recording = flags.record === undefined ? undefined : recorder(flags.record);
  // Registered before the server, so it closes the file after the server's stop has observed
  // the close of every attachment still open.
  if (recording !== undefined) {
    yield* Effect.addFinalizer(() => Effect.sync(recording.close));
  }
  const role = yield* own(
    recording === undefined ? { port } : { port, observe: recording.observe }
  ).pipe(
    // Only the owner sees frames, so only it opens the file, once the port is its own.
    Effect.tap(() => Effect.sync(() => recording?.open(defaultRingSize))),
    Effect.map(({ started, reads }) => ({ name: "owner", started, reads })),
    Effect.catchTag("PortTaken", () => {
      const started = urlsOf(port);
      return Effect.map(follow(started.readUrl), (reads) => ({ name: "follower", started, reads }));
    })
  );
  const unrecorded =
    recording !== undefined && role.name === "follower"
      ? "frond-hub: not recording: only the owner sees frames\n"
      : "";
  return yield* serve(
    role.reads,
    `frond-hub: ${role.name}, attach ${role.started.attachUrl}\n${unrecorded}`
  );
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
