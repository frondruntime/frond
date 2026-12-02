import { withImports } from "@frondruntime/site-kit/sample-imports";
import { codeToHtml, type DecorationItem, type ShikiTransformer } from "shiki";
import { codeTheme } from "./codeTheme";
import { sampleRegion } from "./landingSamples";

// Server only: the landing page highlights its samples at build time. `landingSamples.ts` stays
// free of Shiki because the runtime graph island imports it into the client bundle.
// Ported from Sorus's `apps/site/src/lib/landingSamples.ts`; the site kit should carry it
// (site-kit-backport.md).

/** An error a sample marks under the line it is on: one the compiler reports, or one the line throws. */
interface MarkedError {
  /** The line the error is on, counted from zero after the marks are taken out. */
  readonly line: number;
  readonly column: number;
  readonly length: number;
  readonly message: string;
  /** `type` for a mark that starts `error TS`, `throw` for one that starts `Error: `. */
  readonly kind: "type" | "throw";
  /** The short label under the span: the compiler's code for a type error, "throws" for a throw. */
  readonly label: string;
}

// `//      ^^^^^ error TS2540: …` under a line: the carets sit under the span the compiler
// reports, and the rest is its message, captured from `bun run typecheck` with the
// `@ts-expect-error` above the line removed. `//  ^^^ Error: …` marks what the line throws
// when it runs instead.
const errorMark = /^\s*\/\/\s*(\^+) (.+)$/;

function takeErrorMarks(code: string): {
  readonly code: string;
  readonly errors: ReadonlyArray<MarkedError>;
} {
  const lines: Array<string> = [];
  const errors: Array<MarkedError> = [];
  for (const line of code.split("\n")) {
    const match = errorMark.exec(line);
    const [, carets, message] = match ?? [];
    if (carets === undefined || message === undefined || lines.length === 0) {
      lines.push(line);
      continue;
    }
    const kind = message.startsWith("Error: ") ? "throw" : "type";
    errors.push({
      line: lines.length - 1,
      column: line.indexOf("^"),
      length: carets.length,
      message,
      kind,
      label:
        kind === "throw"
          ? "throws"
          : `type error ${/^error (TS\d+)/.exec(message)?.[1] ?? ""}`.trimEnd(),
    });
  }
  return { code: lines.join("\n"), errors };
}

/** What the note under a marked span prints: the whole message, or a short label. */
type SampleNotes = "message" | "label";

/**
 * Prints each marked error as its own line under the code it marks: carets, then its message, or
 * with `label` a short label and the message as the note's title.
 */
const errorNotes = (errors: ReadonlyArray<MarkedError>, notes: SampleNotes): ShikiTransformer => ({
  name: "frond:error-notes",
  // `pre`, not `code`: Shiki applies decorations in its own `code` hook and refuses a code element
  // whose line count no longer matches the source.
  pre(pre) {
    const node = pre.children.find((child) => child.type === "element" && child.tagName === "code");
    if (node === undefined || node.type !== "element") {
      throw new Error("Shiki printed a pre without a code element");
    }
    const lines = node.children.filter(
      (child) => child.type === "element" && child.properties["class"] === "line"
    );
    // From the last error up, so each insertion leaves the earlier positions alone.
    for (const error of [...errors].reverse()) {
      const line = lines[error.line];
      if (line === undefined) {
        throw new Error(`An error mark points past the sample's last line: ${error.message}`);
      }
      // The note is a block, so it ends the line itself: it takes the place of the newline after
      // the line, which would otherwise print an empty line under it.
      const after = node.children.indexOf(line) + 1;
      const next = node.children[after];
      const newline = next !== undefined && next.type === "text" && next.value === "\n" ? 1 : 0;
      node.children.splice(after, newline, {
        type: "element",
        tagName: "span",
        properties: {
          class: `code-error-note is-${error.kind}${notes === "label" ? " is-label" : ""}`,
          style: `--column: ${error.column}`,
          // hast drops an undefined property, so the message shows as a title only on a label.
          title: notes === "label" ? error.message : undefined,
        },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { class: "code-error-carets" },
            children: [{ type: "text", value: "^".repeat(error.length) }],
          },
          { type: "text", value: ` ${notes === "label" ? error.label : error.message}` },
        ],
      });
    }
  },
});

/**
 * The errors of one line as one mark: the span from the first error's start to the last one's end,
 * labeled with each label in order, so a line that fails to compile and also throws, such as an
 * `async` handler, takes one note under it, not two.
 */
const oneMarkPerLine = (errors: ReadonlyArray<MarkedError>): ReadonlyArray<MarkedError> => {
  const lines = new Map<number, Array<MarkedError>>();
  for (const error of errors) {
    lines.set(error.line, [...(lines.get(error.line) ?? []), error]);
  }
  return [...lines].map(([line, marks]) => {
    const column = Math.min(...marks.map((mark) => mark.column));
    const end = Math.max(...marks.map((mark) => mark.column + mark.length));
    return {
      line,
      column,
      length: end - column,
      message: marks.map((mark) => mark.message).join("\n"),
      kind: marks.some((mark) => mark.kind === "type") ? "type" : "throw",
      label: marks.map((mark) => mark.label).join(", "),
    };
  });
};

/**
 * A sample region, or several one after another, as highlighted HTML under the imports they use,
 * their marked errors underlined and printed under their lines.
 */
export function highlightSample(
  source: string,
  name: string | ReadonlyArray<string>,
  notes: SampleNotes = "message"
): Promise<string> {
  const names = typeof name === "string" ? [name] : name;
  const regions = names.map((region) => sampleRegion(source, region)).join("\n\n");
  const taken = takeErrorMarks(withImports(source, regions));
  const errors = notes === "label" ? oneMarkPerLine(taken.errors) : taken.errors;
  const decorations = errors.map(
    (error): DecorationItem => ({
      start: { line: error.line, character: error.column },
      end: { line: error.line, character: error.column + error.length },
      properties: {
        class: `code-error-span is-${error.kind}`,
        title: notes === "label" ? error.message : undefined,
      },
    })
  );
  return codeToHtml(taken.code, {
    lang: "tsx",
    theme: codeTheme,
    decorations,
    transformers: [errorNotes(errors, notes)],
  });
}

/** A problem's number on the lines of a printed sample: each `text` must match exactly one line. */
export type SampleMark = readonly [text: string, problem: number];

/** A sample printed with numbered marks, and how many of its lines are code. */
export interface MarkedSample {
  readonly html: string;
  /** Lines that are not imports, blank, or comments: the count both sides of a comparison use. */
  readonly lines: number;
}

const isCountedLine = (line: string): boolean => {
  const text = line.trim();
  return text !== "" && !text.startsWith("//") && !text.startsWith("import ");
};

/**
 * Sample regions, one after another under the imports they use, each line that a mark matches carrying the problems it solves:
 * `data-marks` lists their numbers for the page's script and styles, and a gutter prints them,
 * hidden from copy and from assistive technology, which reads the legend instead. A mark that
 * matches no line, or more than one, fails the build, so an edit to a sample cannot move a number
 * silently.
 */
export async function highlightMarked(
  source: string,
  names: ReadonlyArray<string>,
  marks: ReadonlyArray<SampleMark>
): Promise<MarkedSample> {
  const name = names.join(", ");
  const code = withImports(
    source,
    names.map((region) => sampleRegion(source, region)).join("\n\n")
  );
  const lines = code.split("\n");
  const problems = new Map<number, Array<number>>();
  for (const [text, problem] of marks) {
    const matches = lines.flatMap((line, index) => (line.includes(text) ? [index] : []));
    const [line] = matches;
    if (line === undefined || matches.length > 1) {
      throw new Error(`A mark on ${name} matches ${matches.length} lines, not one: ${text}`);
    }
    const numbers = problems.get(line) ?? [];
    if (!numbers.includes(problem)) numbers.push(problem);
    problems.set(line, numbers.sort());
  }
  const html = await codeToHtml(code, {
    lang: "tsx",
    theme: codeTheme,
    transformers: [
      {
        name: "frond:problem-marks",
        line(node, line) {
          const numbers = problems.get(line - 1);
          if (numbers === undefined) return;
          const marks = numbers.join(" ");
          node.properties["data-marks"] = marks;
          // A run of lines with the same numbers prints them once, on its first line.
          if (problems.get(line - 2)?.join(" ") === marks) return;
          node.children.unshift({
            type: "element",
            tagName: "span",
            properties: { class: "code-marks", "aria-hidden": "true" },
            children: numbers.map((problem) => ({
              type: "element",
              tagName: "span",
              properties: { class: "code-mark", "data-mark": String(problem) },
              children: [{ type: "text", value: String(problem) }],
            })),
          });
        },
      },
    ],
  });
  return { html, lines: lines.filter(isCountedLine).length };
}
