/**
 * The API names a skill may print, read from the packages' source through the
 * TypeScript checker, and the check that every name a skill prints is one of
 * them. A code span `Frond.Outcome.getOrThrow` must walk a chain of members of
 * `Frond`, `handle.retry`, `runtime.stop`, and `context.update` must name a
 * member of the handle, the runtime, or a body's context, a `use...` call a
 * hook of `@frondruntime/react`, Sorus React, or React, and a span that ends in
 * `Error` an error a package or the language defines. The names come from the
 * source through the `source` export condition, so a rename in `src` fails the
 * build of every skill that still prints the old name.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { fail } from "./slices.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface Names {
  /** Each module by its dotted path (`Frond`, `Frond.Key`, `Testing`) with its members. */
  readonly modules: ReadonlyMap<string, ReadonlySet<string>>;
  /** The members of what a runtime hands out, by the name the docs give it. */
  readonly handedOut: ReadonlyMap<string, ReadonlySet<string>>;
  /** The hooks of `@frondruntime/react`, Sorus React, and React. */
  readonly hooks: ReadonlySet<string>;
  /** Every error class or type a package exports, and the language's own. */
  readonly errors: ReadonlySet<string>;
}

/** The entries a skill may name, each from the package's source. */
const entries = [
  ["core", "@frondruntime/core"],
  ["testing", "@frondruntime/core/testing"],
  ["frondReact", "./index"],
  ["devtools", join(root, "packages/devtools/src/index")],
  ["hub", join(root, "packages/hub/src/index")],
  ["sorusReact", "@frondruntime/sorus-react"],
  ["react", "react"],
] as const;

/** The packages whose hooks a skill may name. */
const hookEntries: ReadonlyArray<string> = ["frondReact", "sorusReact", "react"];

export function loadNames(): Names {
  // The file sits in the React package, where `react` and Sorus React resolve.
  const file = join(root, "packages/react/src/skill-names.ts");
  const text = [
    ...entries.map(([name, specifier]) => `import * as ${name} from "${specifier}";`),
    `import type { Frond } from "@frondruntime/core";`,
    `import type { TestRuntime } from "@frondruntime/core/testing";`,
    "export type HandleMember = keyof Frond.Handle<unknown, unknown, unknown, unknown, unknown>;",
    // A test's runtime is a runtime too, with the members a test reads.
    "export type RuntimeMember = keyof Frond.Runtime | keyof TestRuntime;",
    "export type ContextMember =",
    "  | keyof Frond.NodeContext",
    "  | keyof Frond.OperationContext<unknown>",
    "  | keyof Frond.RefreshContext<unknown>",
    "  | keyof Frond.LiveContext<unknown>;",
    `export type Uses = [${entries.map(([name]) => `typeof ${name}`).join(", ")}];`,
  ].join("\n");
  const config = ts.readConfigFile(join(root, "tsconfig.base.json"), ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
  const host = ts.createCompilerHost({ ...options, types: [] });
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, language, ...rest) =>
    name === file
      ? ts.createSourceFile(name, text, language, true)
      : getSourceFile.call(host, name, language, ...rest);
  const fileExists = host.fileExists;
  host.fileExists = (name) => name === file || fileExists.call(host, name);
  const program = ts.createProgram([file], { ...options, types: [] }, host);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  if (source === undefined) fail("the names file did not load");

  const moduleOf = (specifier: string): ts.Symbol => {
    const statement = source.statements.find(
      (node): node is ts.ImportDeclaration =>
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === specifier
    );
    const symbol =
      statement === undefined ? undefined : checker.getSymbolAtLocation(statement.moduleSpecifier);
    if (symbol === undefined) fail(`${specifier} does not resolve from packages/react/src`);
    return symbol;
  };
  const resolved = (symbol: ts.Symbol): ts.Symbol =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  const modules = new Map<string, Set<string>>();
  const errors = new Set<string>();
  const hooks = new Set<string>();

  /**
   * Adds `symbol` under `path` when it has members: a namespace (`Frond`, `Protocol`) by its
   * exports, types included, and a value (`Frond.Key`, `Testing`) by its properties. Its
   * capitalized members are added in turn, one level down.
   */
  const addModule = (path: string, symbol: ts.Symbol, depth: number): void => {
    const namespace = (symbol.flags & ts.SymbolFlags.Module) !== 0;
    const members = namespace
      ? checker.getExportsOfModule(symbol)
      : symbol.flags & ts.SymbolFlags.Value
        ? checker.getPropertiesOfType(checker.getTypeOfSymbol(symbol))
        : [];
    const names = members.map((member) => member.name).filter((name) => name !== "prototype");
    if (names.length === 0) return;
    const known = modules.get(path) ?? new Set<string>();
    for (const name of names) known.add(name);
    modules.set(path, known);
    for (const member of members) {
      if (/Error$/.test(member.name)) errors.add(member.name);
      if (depth > 0 && /^[A-Z]/.test(member.name)) {
        addModule(`${path}.${member.name}`, resolved(member), depth - 1);
      }
    }
  };

  for (const [name, specifier] of entries) {
    for (const exported of checker.getExportsOfModule(moduleOf(specifier))) {
      if (/Error$/.test(exported.name)) errors.add(exported.name);
      if (hookEntries.includes(name) && /^use[A-Z]/.test(exported.name)) hooks.add(exported.name);
      // React's own namespace and Effect's modules are not Frond's to check.
      if (name === "react" || name === "sorusReact") continue;
      if (/^[A-Z]/.test(exported.name)) addModule(exported.name, resolved(exported), 1);
    }
  }
  for (const symbol of checker.getSymbolsInScope(source, ts.SymbolFlags.Value)) {
    if (/^[A-Z]\w*Error$/.test(symbol.name)) errors.add(symbol.name);
  }

  const literals = (alias: string): ReadonlySet<string> => {
    const declaration = source.statements.find(
      (node): node is ts.TypeAliasDeclaration =>
        ts.isTypeAliasDeclaration(node) && node.name.text === alias
    );
    if (declaration === undefined) fail(`the names file declares no ${alias}`);
    const type = checker.getTypeAtLocation(declaration.name);
    const values = (type.isUnion() ? type.types : [type]).flatMap((member) =>
      member.isStringLiteral() ? [member.value] : []
    );
    if (values.length === 0) fail(`${alias} resolved to no string literal`);
    return new Set(values);
  };
  const handedOut = new Map<string, ReadonlySet<string>>([
    ["handle", literals("HandleMember")],
    ["runtime", literals("RuntimeMember")],
    ["context", literals("ContextMember")],
  ]);
  return { modules, handedOut, hooks, errors };
}

/**
 * Names the docs print for another library, or for an error the runtime
 * throws without exporting its class, which resolve in none of Frond's
 * packages.
 */
const foreign: ReadonlySet<string> = new Set([
  // The name of the error `Frond.Outcome.getOrThrow` throws, carrying the outcome.
  "FrondError",
  // Effect's HTTP server error, which the hub's `start` fails with when it cannot serve.
  "ServeError",
]);

/**
 * Every name in `text` that resolves nowhere, as `where: name`. `text` is
 * Markdown: inline code spans are checked, and prose too when `prose` is set
 * (a description, which has no code spans). Fenced code is skipped: a
 * reference's samples are regions the site's type check compiles.
 */
export function unresolved(
  names: Names,
  where: string,
  text: string,
  prose = false
): ReadonlyArray<string> {
  const problems: string[] = [];
  const outside = text.replace(/```[\s\S]*?```/g, "");
  const spans = prose ? [outside] : [...outside.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "");
  for (const span of spans) {
    // A chain is walked while each step is a module: `Frond.Outcome.getOrThrow` checks both dots.
    for (const match of span.matchAll(/(?<![\w.$])[A-Z]\w*(?:\.[a-zA-Z_$][\w$]*)+/g)) {
      const steps = match[0].split(".");
      let path = steps[0] ?? "";
      for (const step of steps.slice(1)) {
        const members = names.modules.get(path);
        if (members === undefined) break;
        if (!members.has(step) && !foreign.has(`${path}.${step}`)) {
          problems.push(`${where}: ${path}.${step} is no member of ${path}`);
          break;
        }
        path = `${path}.${step}`;
      }
    }
    // A path such as `runtime/runtime.ts` names a source file, not a member.
    for (const match of span.matchAll(/(?<![\w.$/])(handle|runtime|context)\.([a-zA-Z]\w*)/g)) {
      const [, holder = "", member = ""] = match;
      if (!names.handedOut.get(holder)?.has(member)) {
        problems.push(`${where}: ${holder}.${member} is no member of a ${holder}`);
      }
    }
    for (const match of span.matchAll(/(?<![\w.$])(use[A-Z]\w*)/g)) {
      const hook = match[1] ?? "";
      if (!names.hooks.has(hook) && !foreign.has(hook)) {
        problems.push(`${where}: ${hook} is no hook of Frond React, Sorus React, or React`);
      }
    }
    // A span that is an error class names an error a package or the language defines.
    if (/^[A-Z]\w*Error$/.test(span) && !names.errors.has(span) && !foreign.has(span)) {
      problems.push(`${where}: ${span} is no error a package exports`);
    }
  }
  return problems;
}
