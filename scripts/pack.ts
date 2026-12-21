/**
 * Packs each shipped package and installs the tarballs into a new project outside the workspace,
 * the way a user installs them, then typechecks and runs code against them. Publishes nothing.
 * `bun scripts/pack.ts` works in a temporary directory and removes it; `--keep` keeps it and
 * prints where it is.
 *
 * The project imports every entry with `moduleResolution: "NodeNext"`, without the `source`
 * condition and with `skipLibCheck` off, so it reads and checks what the tarballs ship and not
 * the workspace's sources.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  packageDirectory,
  run,
  type ShippedPackage,
  shippedPackages,
  workspaceRoot,
} from "./packages.ts";

export type Tarballs = ReadonlyArray<readonly [ShippedPackage, string]>;

interface Manifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly overrides?: Readonly<Record<string, string>>;
}

const readManifest = (directory: string): Manifest =>
  JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as Manifest;

/**
 * A range as the workspace wrote it, with a `file:` path made absolute: the path is relative to
 * the manifest that names it, and the project sits elsewhere.
 */
const fromManifest = (directory: string, range: string): string =>
  range.startsWith("file:") ? `file:${resolve(directory, range.slice("file:".length))}` : range;

/** The version the workspace installs a dependency at, so the project matches the tests. */
const workspaceVersion = (directory: string, name: string): string => {
  const absolute = join(workspaceRoot, directory);
  const manifest = readManifest(absolute);
  const version = manifest.devDependencies?.[name] ?? manifest.dependencies?.[name];
  if (version === undefined) {
    throw new Error(`${directory}/package.json names no version of ${name}`);
  }
  return fromManifest(absolute, version);
};

/** The workspace's own overrides, such as Sorus packages installed from local tarballs. */
const workspaceOverrides = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(readManifest(workspaceRoot).overrides ?? {}).map(([name, range]) => [
      name,
      fromManifest(workspaceRoot, range),
    ])
  );

/** Packs each package into `tarballs`; its `prepack` script builds its `dist` first. */
const pack = (tarballs: string): Tarballs =>
  shippedPackages.map((shipped) => {
    const before = new Set(readdirSync(tarballs));
    run(
      `pack ${shipped.name}`,
      ["bun", "pm", "pack", "--destination", tarballs],
      packageDirectory(shipped)
    );
    const added = readdirSync(tarballs).filter((file) => !before.has(file));
    const [tarball] = added;
    if (added.length !== 1 || tarball === undefined) {
      throw new Error(`pack ${shipped.name}: expected one new tarball, found ${added.join(", ")}`);
    }
    return [shipped, join(tarballs, tarball)] as const;
  });

/**
 * Every request for a Frond package resolves to its tarball, directly and through the other
 * packages, so the registry is never asked for one. The rest comes from where the workspace
 * installs it, at the versions the workspace tests against, and the workspace's overrides apply.
 */
const projectManifest = (project: string, tarballs: Tarballs): unknown => {
  const fromTarballs = Object.fromEntries(
    tarballs.map(([shipped, tarball]) => [shipped.name, `file:${relative(project, tarball)}`])
  );
  return {
    name: "frond-pack-smoke",
    private: true,
    type: "module",
    dependencies: {
      ...fromTarballs,
      "@frondruntime/sorus": workspaceVersion("packages/core", "@frondruntime/sorus"),
      "@frondruntime/sorus-effect": workspaceVersion("packages/core", "@frondruntime/sorus-effect"),
      "@frondruntime/sorus-react": workspaceVersion("packages/react", "@frondruntime/sorus-react"),
      effect: workspaceVersion("packages/core", "effect"),
      react: workspaceVersion("packages/react", "react"),
      "react-dom": workspaceVersion("packages/react", "react-dom"),
    },
    devDependencies: {
      "@types/bun": workspaceVersion(".", "@types/bun"),
      "@types/react": workspaceVersion("packages/react", "@types/react"),
      "@types/react-dom": workspaceVersion("packages/react", "@types/react-dom"),
      typescript: workspaceVersion(".", "typescript"),
    },
    overrides: { ...workspaceOverrides(), ...fromTarballs },
  };
};

/** `skipLibCheck` is off, so the declarations the tarballs ship are checked too. */
const projectTsconfig = {
  compilerOptions: {
    strict: true,
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    jsx: "react-jsx",
    noEmit: true,
    skipLibCheck: false,
    types: ["bun"],
  },
  include: ["index.tsx"],
};

/**
 * Typechecks, then runs, through every entry. A node class from the main entry goes into the
 * testing entry's `replace` and into the React adapter's hooks, and the runtime the testing entry
 * starts is typed as the main entry's, so a type the entries share must be one type; the expected
 * errors fail if a declaration resolved to `any`.
 */
const projectSource = `import { Frond } from "@frondruntime/core";
import { paramsText } from "@frondruntime/core/adapter";
import { Testing } from "@frondruntime/core/testing";
import { ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED } from "@frondruntime/devtools";
import { follow, start } from "@frondruntime/hub";
import { Realm } from "@frondruntime/sorus";
import { FrondProvider, useNode } from "@frondruntime/react";
import { Effect, Exit, Scope } from "effect";
import { renderToString } from "react-dom/server";

const fail = (message: string): never => {
  throw new Error(message);
};

class Quote extends Frond.Node(
  { name: "Quote", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(100);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class FakeQuote extends Frond.Node(
  { name: "FakeQuote", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(7);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

const runtime: Frond.Runtime = Effect.runSync(Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "unbounded" }));
const quote: number = (await Effect.runPromise(runtime.handle(Quote).read)).result;
if (quote !== 100) fail("the runtime did not read the node's value");
// @ts-expect-error a node of a number reads no string
const wrong: string = (await Effect.runPromise(runtime.handle(Quote).read)).result;
void wrong;

const Price = () => <p>{useNode(Quote).result}</p>;
const html = renderToString(
  <FrondProvider runtime={runtime}>
    <Price />
  </FrondProvider>
);
if (html !== "<p>100</p>") fail(\`the adapter rendered \${html}\`);
await Effect.runPromise(runtime.stop);

{
  await using test = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Quote, FakeQuote)] })
  );
  const typed: Frond.Runtime = test;
  if ((await Effect.runPromise(typed.handle(Quote).read)).result !== 7) {
    fail("the test runtime did not run the fake in the original's place");
  }
}

{
  const demo = Effect.runSync(
    Frond.Runtime.start({
      realm: Realm.make(),
      closeTimeout: "unbounded",
      replace: [Frond.Runtime.replace(Quote, FakeQuote)],
    })
  );
  if ((await Effect.runPromise(demo.handle(Quote).read)).result !== 7) {
    fail("the runtime did not run the fake in the original's place");
  }
  await Effect.runPromise(demo.stop);
}

if (paramsText({ shop: 1 }) !== paramsText({ shop: 1 })) fail("params text is not stable");
console.log("runtime ok");

{
  const scope = Effect.runSync(Scope.make());
  const hub = await Effect.runPromise(Scope.provide(scope)(start({ port: 0 })));
  const reads = await Effect.runPromise(follow(hub.readUrl));
  const realm = Realm.make();
  const watched = Effect.runSync(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
  const attachment = ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(watched, {
    url: hub.attachUrl,
    name: "pack",
    realm,
    reconnectDelay: "10 millis",
  });
  await Effect.runPromise(watched.handle(Quote).read);
  let tags: ReadonlyArray<string> = [];
  for (let attempt = 0; attempt < 200 && tags.length < 2; attempt += 1) {
    await Bun.sleep(10);
    const answer = await Effect.runPromise(Effect.exit(reads.readEvents({ runtime: "pack" })));
    tags = Exit.isSuccess(answer)
      ? answer.value.events.map((event) => String((event as { _tag: string })._tag))
      : [];
  }
  if (tags.join() !== "AcquireStarted,AcquireEnded") fail(\`the hub read \${tags.join()}\`);
  await attachment.close();
  await Effect.runPromise(watched.stop);
  await Effect.runPromise(Scope.close(scope, Exit.void));
  console.log("devtools ok");
}
`;

/** Text only the testing entry ships, which a bundler keeps as it is. */
const harnessText = "settle takes a runtime";

/** Bundles a file that imports one entry and keeps all it exports, as an app's build resolves it. */
const bundleOf = (project: string, entry: string, name: string): string => {
  writeFileSync(
    join(project, "bundled.ts"),
    `import { ${name} } from "${entry}";\nconsole.log(${name});\n`
  );
  run(
    `bundle ${entry}`,
    ["bun", "build", "bundled.ts", "--outfile=bundled.js", "--target=browser"],
    project
  );
  return readFileSync(join(project, "bundled.js"), "utf8");
};

/**
 * An app that runs on fakes imports only the main entry, so its bundle must hold no test harness.
 * The testing entry's bundle must hold the text looked for, or its absence would prove nothing.
 */
const assertMainEntryLeavesOutTheHarness = (project: string): void => {
  if (!bundleOf(project, "@frondruntime/core/testing", "Testing").includes(harnessText)) {
    throw new Error(`the testing entry's bundle no longer holds "${harnessText}"`);
  }
  if (bundleOf(project, "@frondruntime/core", "Frond").includes(harnessText)) {
    throw new Error("the main entry's bundle holds the test harness");
  }
  console.log("harness left out ok");
};

const installed = (project: string, shipped: ShippedPackage, ...rest: Array<string>): string =>
  join(project, "node_modules", shipped.name, ...rest);

const assertNoWorkspaceRanges = (project: string): void => {
  for (const shipped of shippedPackages) {
    if (readFileSync(installed(project, shipped, "package.json"), "utf8").includes("workspace:")) {
      throw new Error(`the packed package.json of ${shipped.name} keeps a workspace: range`);
    }
  }
  console.log("ranges ok");
};

const assertPackedFiles = (project: string): void => {
  const missing = shippedPackages.flatMap((shipped) =>
    shipped.expectedFiles
      .filter((file) => !existsSync(installed(project, shipped, file)))
      .map((file) => `${shipped.name}/${file}`)
  );
  if (missing.length > 0) {
    throw new Error(`the tarballs are missing ${missing.join(", ")}`);
  }
  console.log("files ok");
};

/**
 * Words that name the workspace's own history, people, machines, or tools, which a published file
 * must not carry: a user reads the tarball, its sourcemaps, and its declarations, and none of these
 * means anything outside the workspace. Matched against every file each tarball installs.
 */
const internalReferences: ReadonlyArray<RegExp> = [
  /frond-?private/i,
  /\bpinna\b/i,
  /\/Users\/[A-Za-z]/,
  /\/home\/user\//,
  /claude\.ai\/(code|artifact)/,
  /\bsession_0[0-9A-Za-z]/,
  /\bCodex\b/,
  /\bFable\b/,
  /\b(TODO|FIXME)\b/,
  /docs\/(decisions|guarantees)\.md/,
];

const filesUnder = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

const assertNoInternalReferences = (project: string): void => {
  const found = shippedPackages.flatMap((shipped) =>
    filesUnder(installed(project, shipped)).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return internalReferences
        .filter((pattern) => pattern.test(text))
        .map((pattern) => `${relative(project, file)}: ${pattern}`);
    })
  );
  if (found.length > 0) {
    throw new Error(`the tarballs name the workspace's internals:\n${found.join("\n")}`);
  }
  console.log("no internal references ok");
};

/** Packages of which a second copy makes two of a type, a class, or a context that must be one. */
const singletons: ReadonlyArray<string> = ["@frondruntime", "effect", "react", "react-dom"];

/**
 * Every nested `node_modules` in the install, at any depth: a copy hoisting could not merge lands
 * in one, under whichever package asked for it.
 */
const nestedModules = (modules: string): ReadonlyArray<string> =>
  readdirSync(modules, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("/node_modules"))
    .map((path) => join(modules, path));

const assertSingleCopies = (project: string): void => {
  for (const nested of nestedModules(join(project, "node_modules"))) {
    const copies = readdirSync(nested).filter((name) => singletons.includes(name));
    if (copies.length > 0) {
      throw new Error(`a second copy of ${copies.join(", ")} sits under ${nested}`);
    }
  }
  console.log("single copies ok");
};

/**
 * Runs the hub's bin as an agent's MCP client launches it, by its path alone, so its shebang runs
 * it: it must say it owns the port, then exit 0 once its stdin closes.
 */
const assertHubBin = async (project: string): Promise<void> => {
  const bin = join(project, "node_modules", ".bin", "frond-hub");
  const child = Bun.spawn([bin, "--port", "0"], {
    cwd: project,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = child.stderr.getReader();
  let stderr = "";
  const deadline = Date.now() + 15_000;
  while (!stderr.includes("\n") && Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    stderr += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  if (!/^frond-hub: owner, attach ws:\/\/127\.0\.0\.1:\d+\/attach$/m.test(stderr)) {
    child.kill();
    throw new Error(`the hub bin did not start: ${stderr}`);
  }
  child.stdin.end();
  const code = await child.exited;
  if (code !== 0) {
    throw new Error(`the hub bin exited ${code} once its stdin closed`);
  }
  console.log("hub bin ok");
};

/**
 * Packs into `work/tarballs`, installs into `work/project`, and checks the install. Answers the
 * tarballs it checked, in dependency order, so a publish uploads those very files.
 */
export const packAndSmoke = async (work: string): Promise<Tarballs> => {
  const tarballs = join(work, "tarballs");
  const project = join(work, "project");
  mkdirSync(tarballs, { recursive: true });
  mkdirSync(project, { recursive: true });
  const packed = pack(tarballs);
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify(projectManifest(project, packed), null, 2)
  );
  writeFileSync(join(project, "tsconfig.json"), JSON.stringify(projectTsconfig, null, 2));
  writeFileSync(join(project, "index.tsx"), projectSource);
  run("install", ["bun", "install", "--linker", "hoisted"], project);
  assertNoWorkspaceRanges(project);
  assertPackedFiles(project);
  assertNoInternalReferences(project);
  assertSingleCopies(project);
  assertMainEntryLeavesOutTheHarness(project);
  run("typecheck", ["bunx", "tsc", "-p", "tsconfig.json"], project);
  console.log(run("run", ["bun", "index.tsx"], project).trimEnd());
  await assertHubBin(project);
  return packed;
};

if (import.meta.main) {
  const keep = Bun.argv.includes("--keep");
  const work = mkdtempSync(join(tmpdir(), "frond-pack-"));
  try {
    await packAndSmoke(work);
  } finally {
    if (keep) {
      console.log(`kept ${work}`);
    } else {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
