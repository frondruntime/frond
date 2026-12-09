import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { App } from "./App.ts";
import { FrondRuntime } from "./FrondRuntime.ts";

const root = document.getElementById("app");
if (root === null) {
  throw new Error("index.html has no #app element");
}

// The runtime starts before the app mounts and stops after it unmounts.
BrowserHost.mount(App, {}, root).pipe(
  Layer.provide(FrondRuntime.layer),
  Layer.launch,
  Effect.runFork
);
