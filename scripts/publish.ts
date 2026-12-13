/**
 * Publishes the packages to npm from a terminal: `bun run npm:publish:alpha` for a prerelease
 * under `next`, `bun run publish:npm` for any version, or `bun run publish:npm:dry-run` to run
 * every step and pass `--dry-run` to npm. Releases are tagged by
 * release-please in GitHub Actions, and published from here.
 *
 * Signing in comes first and the registry is asked second, so a session that cannot publish, or a
 * version that is already out, stops before the minutes of checks rather than after them. Then the
 * workspace checks, the pack check, and the upload of the very tarballs the pack check installed:
 * `npm publish` run in a package directory would pack again, and its pack keeps `workspace:`
 * ranges that `bun pm pack` rewrites. A package already on the registry at its version is skipped,
 * so a publish that stopped halfway finishes when run again.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packAndSmoke } from "./pack";
import { packageDirectory, type ShippedPackage, shippedPackages, workspaceRoot } from "./packages";

export interface PackageManifest {
  readonly name: string;
  readonly version: string;
  readonly private?: boolean;
}

/**
 * The dist-tag a version is published under. A prerelease (`1.0.0-alpha.1`) goes to `next`, so
 * `npm install` without a tag keeps resolving the last release; any other version goes to
 * `latest`. Build metadata after `+` may hold a hyphen and marks no prerelease.
 */
export const distTagOf = (version: string): string =>
  version.split("+")[0]?.includes("-") ? "next" : "latest";

/**
 * The packages are released together at one version, so an install of any of them gets the set
 * it was tested with. Answers that version, or throws with every problem found.
 */
export const checkManifests = (
  manifests: ReadonlyArray<readonly [ShippedPackage, PackageManifest]>
): string => {
  const version = manifests[0]?.[1].version ?? "";
  const problems = manifests.flatMap(([shipped, manifest]) => [
    ...(manifest.name === shipped.name ? [] : [`${shipped.key} is named ${manifest.name}`]),
    ...(manifest.private === true ? [`${manifest.name} is private`] : []),
    ...(manifest.version === version
      ? []
      : [`${manifest.name} is at ${manifest.version}, the first package at ${version}`]),
  ]);
  if (version === "" || problems.length > 0) {
    throw new Error(`manifests: ${problems.join("\n") || "no packages"}`);
  }
  return version;
};

const section = (title: string): void => console.log(`\n== ${title}`);

/** Runs a program with the terminal attached, so its output and its questions reach the user. */
const attached = (step: string, command: ReadonlyArray<string>): void => {
  const finished = Bun.spawnSync([...command], {
    cwd: workspaceRoot,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (finished.exitCode !== 0) {
    throw new Error(`${step} failed: ${command.join(" ")}`);
  }
};

const captured = (command: ReadonlyArray<string>) => {
  const finished = Bun.spawnSync([...command], {
    cwd: workspaceRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: finished.exitCode,
    stdout: finished.stdout.toString(),
    stderr: finished.stderr.toString(),
  };
};

/** `npm whoami`, and `npm login` when it fails. A dry run goes on signed out, and says so. */
const signIn = (dryRun: boolean): void => {
  section("sign in");
  if (!dryRun && !process.stdin.isTTY) {
    throw new Error("sign in: npm login asks questions; run the publish from a terminal");
  }
  const whoami = captured(["npm", "whoami"]);
  if (whoami.exitCode === 0) {
    console.log(`signed in as ${whoami.stdout.trim()}`);
    return;
  }
  if (dryRun) {
    console.log("not signed in to npm; a dry run goes on without it");
    return;
  }
  attached("sign in", ["npm", "login"]);
};

/**
 * Whether `name@version` is on the registry. `npm view` prints nothing for a missing version of a
 * package that exists, and fails with E404 for a package that does not.
 */
const isPublished = (name: string, version: string): boolean => {
  const result = captured(["npm", "view", `${name}@${version}`, "version"]);
  if (result.exitCode === 0) {
    return result.stdout.trim() === version;
  }
  if (result.stderr.includes("E404")) {
    return false;
  }
  throw new Error(`registry ${name}@${version}: ${result.stderr.trim()}`);
};

/** The published files come from `packages`, so a change there must be committed first. */
const checkCleanPackages = (dryRun: boolean): void => {
  const status = captured(["git", "status", "--porcelain", "--", "packages"]).stdout;
  if (status.trim() === "") {
    return;
  }
  const message = `packages has uncommitted changes:\n${status.trimEnd()}`;
  if (!dryRun) {
    throw new Error(`clean packages: ${message}`);
  }
  console.log(`${message}\na publish would stop here`);
};

const publish = async (dryRun: boolean, alphaOnly: boolean): Promise<void> => {
  signIn(dryRun);

  section("registry");
  const manifests = shippedPackages.map(
    (shipped) =>
      [
        shipped,
        JSON.parse(
          readFileSync(join(packageDirectory(shipped), "package.json"), "utf8")
        ) as PackageManifest,
      ] as const
  );
  const version = checkManifests(manifests);
  const tag = distTagOf(version);
  if (alphaOnly && tag !== "next") {
    throw new Error(
      `registry: npm:publish:alpha publishes a prerelease, and ${version} is not one`
    );
  }
  const pending = shippedPackages.filter((shipped) => {
    const published = isPublished(shipped.name, version);
    if (published) {
      console.log(`${shipped.name}@${version} is already published; skipped`);
    }
    return !published;
  });
  if (pending.length === 0) {
    throw new Error(`registry: every package is already published at ${version}`);
  }
  console.log(`to publish at ${version} under ${tag}: ${pending.map((p) => p.name).join(", ")}`);
  checkCleanPackages(dryRun);

  section("checks");
  attached("install", ["bun", "install", "--frozen-lockfile"]);
  attached("lint", ["bun", "run", "lint"]);
  attached("typecheck", ["bun", "run", "typecheck"]);
  attached("test", ["bun", "run", "test"]);

  section("pack");
  const work = mkdtempSync(join(tmpdir(), "frond-publish-"));
  try {
    const tarballs = await packAndSmoke(work);
    section(dryRun ? "publish, dry run" : "publish");
    // In dependency order: the hub's install needs devtools on the registry.
    for (const [shipped, tarball] of tarballs) {
      if (!pending.includes(shipped)) {
        continue;
      }
      console.log(`${shipped.name}@${version}: dist-tag ${tag}`);
      attached(`publish ${shipped.name}`, [
        "npm",
        "publish",
        tarball,
        "--access",
        "public",
        "--tag",
        tag,
        ...(dryRun ? ["--dry-run"] : []),
      ]);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(
    dryRun
      ? "\ndry run done; nothing was published"
      : `\npublished ${pending.map((p) => `${p.name}@${version}`).join(", ")}`
  );
};

if (import.meta.main) {
  try {
    await publish(Bun.argv.includes("--dry-run"), Bun.argv.includes("--alpha"));
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
