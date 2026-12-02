// The React Compiler compiles every hook and component the package exports, so an app built with
// the compiler memoizes them rather than leaving them as they are, and reports nothing about them.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { transformSync } from "@babel/core";
import ReactCompiler, { type LoggerEvent } from "babel-plugin-react-compiler";
import * as exported from "../src/index";

const sources = new URL("../src/", import.meta.url);

/** What the compiler reported on every source file of the package, with the file it was on. */
const compile = (): ReadonlyArray<{ readonly file: string; readonly event: LoggerEvent }> => {
  const events: Array<{ readonly file: string; readonly event: LoggerEvent }> = [];
  for (const file of readdirSync(sources)) {
    const filename = new URL(file, sources).pathname;
    transformSync(readFileSync(filename, "utf8"), {
      filename,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["typescript", "jsx"] },
      plugins: [
        [
          ReactCompiler,
          {
            panicThreshold: "none",
            logger: {
              logEvent: (_filename: string | null, event: LoggerEvent) => {
                events.push({ file, event });
              },
            },
          },
        ],
      ],
    });
  }
  return events;
};

/**
 * Where each function the package exports starts: its file and line. The compiler names no
 * function written as an arrow, so a compiled function is known by where it starts.
 */
const exportedStarts = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  names.map((name) => {
    for (const file of readdirSync(sources)) {
      const lines = readFileSync(new URL(file, sources), "utf8").split("\n");
      const line = lines.findIndex((text) =>
        new RegExp(`^export (?:const|function) ${name}\\b`).test(text)
      );
      if (line !== -1) {
        return `${file}:${line + 1}`;
      }
    }
    return `${name} is declared nowhere in src`;
  });

describe("the React Compiler", () => {
  test("compiles every exported hook and component, and reports no error or skip", () => {
    const events = compile();
    const reported = events.filter(
      ({ event }) =>
        event.kind === "CompileError" ||
        event.kind === "CompileDiagnostic" ||
        event.kind === "CompileSkip" ||
        event.kind === "PipelineError"
    );
    expect(reported).toEqual([]);
    const compiled = new Set(
      events.flatMap(({ file, event }) =>
        event.kind === "CompileSuccess" && event.fnLoc !== null
          ? [`${file}:${event.fnLoc.start.line}`]
          : []
      )
    );
    // The compiler compiles what React's naming rule marks as a hook or a component, so a plain
    // function the package exports, such as `handleOf`, is not one it compiles.
    const functions = Object.entries(exported).flatMap(([name, value]) =>
      typeof value === "function" && /^(?:use[A-Z]|[A-Z])/.test(name) ? [name] : []
    );
    expect(exportedStarts(functions).filter((start) => !compiled.has(start))).toEqual([]);
  });
});
