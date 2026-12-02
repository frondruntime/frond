/**
 * The packages Frond ships, in dependency order: what the build compiles and what the pack check
 * expects in each tarball. One list, so the two cannot disagree.
 */
import { join } from "node:path";

export interface ShippedPackage {
  /** The directory under `packages`, and the name the command line takes. */
  readonly key: string;
  readonly name: string;
  /** Each entry's module under `src`, without the extension. */
  readonly entries: ReadonlyArray<string>;
  /** Paths the tarball holds, relative to the package. */
  readonly expectedFiles: ReadonlyArray<string>;
}

const shippedPackage = (
  key: string,
  entries: ReadonlyArray<string>,
  documents: ReadonlyArray<string> = []
): ShippedPackage => ({
  key,
  name: `@frondruntime/${key}`,
  entries,
  expectedFiles: [
    "package.json",
    // npm shows the README on the package's page, and the license travels with the code.
    "README.md",
    "LICENSE",
    ...documents,
    ...entries.flatMap((entry) => [`src/${entry}.ts`, `dist/${entry}.js`, `dist/${entry}.d.ts`]),
  ],
});

/** A package comes after every package it depends on. */
export const shippedPackages: ReadonlyArray<ShippedPackage> = [
  // Core ships its rules for agents, which the skills under `skills/` are built from.
  shippedPackage("core", ["index", "adapter", "testing"], ["AGENTS.md"]),
  shippedPackage("react", ["index"]),
  shippedPackage("devtools", ["index"]),
  shippedPackage("hub", ["index", "main"]),
];

/** The workspace root, one directory above this file, whatever directory a command starts in. */
export const workspaceRoot: string = join(import.meta.dir, "..");

export const packageDirectory = (shipped: ShippedPackage): string =>
  join(workspaceRoot, "packages", shipped.key);

/** The packages the keys select, in dependency order; every package when none is named. */
export const selectPackages = (keys: ReadonlyArray<string>): ReadonlyArray<ShippedPackage> => {
  const known = shippedPackages.map((shipped) => shipped.key);
  const unknown = keys.filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    throw new Error(`unknown packages: ${unknown.join(", ")}; known: ${known.join(", ")}`);
  }
  return keys.length === 0
    ? shippedPackages
    : shippedPackages.filter((shipped) => keys.includes(shipped.key));
};

/** Runs a program to its end in `cwd`, and returns what it printed; a nonzero exit throws. */
export const run = (step: string, command: ReadonlyArray<string>, cwd: string): string => {
  const finished = Bun.spawnSync([...command], { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = finished.stdout.toString();
  if (finished.exitCode !== 0) {
    const stderr = finished.stderr.toString();
    throw new Error(`${step} failed: ${command.join(" ")}\n${stdout}${stderr}`);
  }
  return stdout;
};
