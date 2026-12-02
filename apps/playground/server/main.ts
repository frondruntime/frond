// Starts the chat server for the playground: `bun run --cwd apps/playground server`.
import { BunRuntime } from "@effect/platform-bun";
import { Layer } from "effect";
import { Backend } from "./backend";
import { serve } from "./server";

const port = Number(process.env["PLAYGROUND_PORT"] ?? 8787);

Layer.launch(
  serve(port).pipe(Layer.provide(Backend.layer({ latencyMs: 150, failureRate: 0 })))
).pipe(BunRuntime.runMain);
