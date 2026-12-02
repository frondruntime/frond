// Builds the real-shape benchmark for Node and for Hermes, then runs it on Node. Pass
// `--build-only` to build without running, for a Hermes run elsewhere. The bundles land in
// `packages/core/bench/dist/`, which git ignores.
import { join } from "node:path";

const bench = join(import.meta.dir, "..", "packages", "core", "bench");
const entry = join(bench, "realShape.ts");
const out = join(bench, "dist");

const build = async (target: "node" | "browser", format: "esm" | "iife", name: string) => {
  const result = await Bun.build({
    entrypoints: [entry],
    conditions: ["source"],
    target,
    format,
    minify: false,
    outdir: out,
    naming: name,
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `bench: the ${name} build failed`);
  }
  return join(out, name);
};

const node = await build("node", "esm", "realShape.node.mjs");
const hermes = await build("browser", "iife", "realShape.hermes.js");
console.log(`bench: built ${node} and ${hermes}`);

if (!process.argv.includes("--build-only")) {
  // `--expose-gc` lets the benchmark collect before it reads the heap.
  const child = Bun.spawn(["node", "--expose-gc", node], { stdout: "inherit", stderr: "inherit" });
  process.exitCode = await child.exited;
}
