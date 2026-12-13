// What the compiler refuses where a hook or `Preload` is given a key with a field its node's key
// type does not declare, beside the exact forms it accepts. Compiles
// `compile-errors/key.fixture.tsx`, which the package's typecheck leaves out.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("a hook given a key with a field its type does not declare refuses it", async () => {
  const fixture = fileURLToPath(new URL("./compile-errors/key.fixture.tsx", import.meta.url));
  const project = fileURLToPath(new URL("./compile-errors/tsconfig.json", import.meta.url));
  const compile = Bun.spawn(["bunx", "tsc", "-p", project, "--pretty", "false"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(compile.stdout).text();
  await compile.exited;
  const errorLines = new Set<number>();
  let last = "";
  const lastLines = new Map<number, string>();
  for (const text of output.split("\n")) {
    const opened = /^(.+)\((\d+),\d+\): error TS\d+: (.*)$/.exec(text);
    if (opened !== null) {
      expect(fixture.endsWith(opened[1] ?? "")).toBe(true);
      const line = Number(opened[2]);
      errorLines.add(line);
      last = String(line);
      lastLines.set(line, opened[3] ?? "");
    } else if (text.trim() !== "") {
      lastLines.set(Number(last), text.trim());
    }
  }
  const lines = (await Bun.file(fixture).text()).split("\n");
  const marked = lines.flatMap((line, index) => (line.includes("// MARK") ? [index + 1] : []));
  expect([...errorLines].sort((a, b) => a - b)).toEqual(marked);
  // A union given as the key is refused through its wide member, deeper in the message.
  for (const line of marked.filter((line) => !/union/.test(lines[line - 1] ?? ""))) {
    expect(lastLines.get(line)).toEndWith("is not assignable to type 'NotAFieldOfTheKey'.");
  }
}, 60_000);
