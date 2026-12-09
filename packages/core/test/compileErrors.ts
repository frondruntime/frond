// Compiles a fixture under `compile-errors/`, which the package's typecheck leaves out, and reads
// each error the pinned compiler prints for it.
import { fileURLToPath } from "node:url";

/** A fixture's path and the errors in it, by the line each is on. */
export const compiled = async (
  fixtureName: string,
  projectName: string
): Promise<{ readonly source: string; readonly byLine: ReadonlyMap<number, string> }> => {
  const fixture = fileURLToPath(new URL(`./compile-errors/${fixtureName}`, import.meta.url));
  const project = fileURLToPath(new URL(`./compile-errors/${projectName}`, import.meta.url));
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
  return { source: await Bun.file(fixture).text(), byLine };
};

/** The line of a fixture that holds `text`, so a test does not pin line numbers. */
export const lineOf = (source: string, text: string): number =>
  source.split("\n").findIndex((line) => line.includes(text)) + 1;
