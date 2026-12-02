/**
 * Builds the shipped packages into each package's `dist`: the JavaScript as ES modules, and a
 * declaration file for each source module. `bun scripts/build.ts [package...]` builds the named
 * packages, or every package when none is named.
 *
 * The declarations stay one file per module rather than one rolled-up file per entry, so a type
 * the entries share is one type: the `Frond.Runtime` that `@frondruntime/core/testing` starts is
 * the one the main entry and the React adapter take. Their maps point into `src`, which ships
 * beside them.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { packageDirectory, run, type ShippedPackage, selectPackages } from "./packages.ts";

/**
 * One module per entry, with what the entries share split into chunks, so a class the entries
 * share is one class at run time. Every package import stays an import.
 */
const buildJavaScript = async (shipped: ShippedPackage, directory: string): Promise<void> => {
  const result = await Bun.build({
    entrypoints: shipped.entries.map((entry) => join(directory, "src", `${entry}.ts`)),
    format: "esm",
    // The production JSX runtime: an app's own build picks React's development build, not ours.
    jsx: { runtime: "automatic", development: false },
    outdir: join(directory, "dist"),
    packages: "external",
    root: join(directory, "src"),
    splitting: true,
    sourcemap: "external",
    target: "browser",
    tsconfig: join(directory, "tsconfig.build.json"),
  });
  if (!result.success) {
    throw new Error(`${shipped.name} javascript failed:\n${result.logs.map(String).join("\n")}`);
  }
};

const relativeSpecifier = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']*)\2/g;

const declarationFiles = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".d.ts"))
    .map((file) => join(directory, file));

/**
 * The sources import each other without an extension, which a bundler resolves and Node's
 * resolution does not, so a project checking with `moduleResolution: "NodeNext"` would find no
 * module behind them. Each relative specifier in the declarations gets the `.js` of the module it
 * names, or of its directory's `index`.
 */
const addExtensions = (dist: string): void => {
  for (const file of declarationFiles(dist)) {
    const text = readFileSync(file, "utf8");
    const rewritten = text.replace(
      relativeSpecifier,
      (_match, lead: string, quote: string, specifier: string) => {
        const target = join(dirname(file), specifier);
        const extension = existsSync(`${target}.d.ts`)
          ? ".js"
          : existsSync(join(target, "index.d.ts"))
            ? "/index.js"
            : undefined;
        if (extension === undefined) {
          throw new Error(`${relative(dist, file)} imports ${specifier}, which has no declaration`);
        }
        return `${lead}${quote}${specifier}${extension}${quote}`;
      }
    );
    if (rewritten !== text) {
      writeFileSync(file, rewritten);
    }
  }
};

const emitDeclarations = (shipped: ShippedPackage, directory: string): void => {
  run(`${shipped.name} declarations`, ["bunx", "tsc", "-p", "tsconfig.build.json"], directory);
  addExtensions(join(directory, "dist"));
};

/** Builds the packages in the order given. */
export const buildPackages = async (packages: ReadonlyArray<ShippedPackage>): Promise<void> => {
  for (const shipped of packages) {
    const directory = packageDirectory(shipped);
    rmSync(join(directory, "dist"), { recursive: true, force: true });
    await buildJavaScript(shipped, directory);
    emitDeclarations(shipped, directory);
    console.log(`${shipped.name} built`);
  }
};

if (import.meta.main) {
  await buildPackages(selectPackages(Bun.argv.slice(2)));
}
