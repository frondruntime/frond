// What the compiler prints for a dependency mistake: the dependency named by its class, not by the
// eight types the class carries. Compiles `compile-errors/dependencies.fixture.ts`, which the
// package's typecheck leaves out, and reads each message.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./compile-errors/dependencies.fixture.ts", import.meta.url));
const project = fileURLToPath(new URL("./compile-errors/tsconfig.json", import.meta.url));

/** Each error in the fixture, by the line it is on, as the pinned compiler prints it. */
const messages = async (): Promise<ReadonlyMap<number, string>> => {
  const compile = Bun.spawn(["bunx", "tsc", "-p", project, "--pretty", "false"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(compile.stdout).text();
  await compile.exited;
  const byLine = new Map<number, string>();
  // Each error opens with `path(line,column): error TSnnnn: ` and may run onto indented lines.
  let line = 0;
  for (const text of output.split("\n")) {
    const opened = /^(.+)\((\d+),\d+\): error TS\d+: (.*)$/.exec(text);
    if (opened !== null) {
      if (!fixture.endsWith(opened[1] ?? "")) {
        throw new Error(text);
      }
      line = Number(opened[2]);
      byLine.set(line, opened[3] ?? "");
    } else if (text.trim() !== "") {
      byLine.set(line, `${byLine.get(line)}\n${text.trim()}`);
    }
  }
  return byLine;
};

/** The line of the fixture that holds `text`, so the test does not pin line numbers. */
const lineOf = (source: string, text: string): number =>
  source.split("\n").findIndex((line) => line.includes(text)) + 1;

test("a dependency mistake prints each dependency as KeyedDependency<typeof Node>", async () => {
  const source = await Bun.file(fixture).text();
  const printed = await messages();
  expect(printed.size).toBe(3);

  expect(printed.get(lineOf(source, "context.dependencies.other"))).toBe(
    "Property 'other' does not exist on type " +
      "'DependencyViews<{ room: KeyedDependency<typeof Room>; }>'."
  );
  expect(printed.get(lineOf(source, "context.dependencies.rooms"))).toBe(
    "Property 'rooms' does not exist on type 'DependencyViews<{ transport: " +
      "KeyedDependency<typeof Transport>; room: KeyedDependency<typeof Room>; }>'. " +
      "Did you mean 'room'?"
  );
  const bare = printed.get(lineOf(source, "dependencies: () => ({ transport: Transport })"));
  expect(bare).toContain(
    "Type 'typeof Transport' is missing the following properties from type " +
      "'KeyedDependency<AnyNodeClass>': node, key"
  );
  expect(bare).not.toContain("unknown");
}, 60_000);
