// A benchmark of the runtime at the shape of a large real app: 242 node definitions, about 1,000
// live instances, dependency chains 10 deep, and one node with 120 dependents. It prints one JSON
// line of timings, in milliseconds unless a name ends in `Us` (microseconds), and the heap each
// instance holds where the host can tell.
//
// `bun run bench` builds it for Node and for Hermes into `bench/dist/` and runs it on Node. On
// Hermes, evaluate `bench/dist/realShape.hermes.js` in a host that gives it a real `setImmediate`,
// as React Native does: without one, Effect's scheduler falls back to a timer for every hop, and
// the numbers measure timers. The script reads `print` when the host has it, else `console.log`.
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { Frond } from "../src/index";

/** What the benchmark reads from the host, each part only where it exists. */
interface Host {
  readonly print?: (line: string) => void;
  readonly performance?: { readonly now: () => number };
  readonly gc?: () => void;
  readonly process?: {
    readonly memoryUsage?: () => { readonly heapUsed: number };
    exitCode?: number;
  };
  readonly HermesInternal?: {
    readonly getInstrumentedStats?: () => { readonly js_allocatedBytes?: number };
  };
}

const host = globalThis as unknown as Host;
const now = (): number => host.performance?.now() ?? Date.now();
const output = (line: string): void => {
  if (host.print === undefined) {
    console.log(line);
  } else {
    host.print(line);
  }
};

/** The heap in use after a collection, where the host can tell; `undefined` elsewhere. */
const heapUsed = (): number | undefined => {
  host.gc?.();
  return (
    host.process?.memoryUsage?.().heapUsed ??
    host.HermesInternal?.getInstrumentedStats?.().js_allocatedBytes
  );
};

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

const median = (samples: ReadonlyArray<number>): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const round = (value: number, digits = 2): number => Number(value.toFixed(digits));

/** The median of `rounds` timed runs of `body`, after `warm` untimed ones. */
const timed = async (rounds: number, body: () => Promise<unknown>, warm = 3): Promise<number> => {
  for (let index = 0; index < warm; index += 1) {
    await body();
  }
  const samples: Array<number> = [];
  for (let index = 0; index < rounds; index += 1) {
    const started = now();
    await body();
    samples.push(now() - started);
  }
  return round(median(samples));
};

/** The mean time of one call of `body`, in microseconds, over `count` calls in sequence. */
const perCallUs = async (count: number, body: () => Promise<unknown>): Promise<number> => {
  for (let index = 0; index < Math.min(count, 200); index += 1) {
    await body();
  }
  const started = now();
  for (let index = 0; index < count; index += 1) {
    await body();
  }
  return round(((now() - started) * 1000) / count);
};

const panels = 120;
const depth = 10;
const settings = 230;
const items = 65;

// The node with many dependents: a session every panel reads.
class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ readonly token: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ token: Box.make(ctx.realm, 1) });
      },
      { timeout: "5 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (ctx) {
        ctx.update((read, write) => {
          write(ctx.result.token, read(ctx.result.token) + 1);
        });
        yield* Effect.void;
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

class Panel extends Frond.Node(
  {
    name: "Panel",
    key: Frond.Key.structure<{ readonly id: number }>(),
    result: Frond.Result.type<{ readonly selected: Box<boolean> }>(),
    dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ selected: Box.make(ctx.realm, false) });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      select: Frond.Operation(
        function* (ctx) {
          return yield* Effect.succeed(ctx.key.id);
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}

type Item = { readonly item: number };

/** A chain level's class: one per depth, each reading the level below it for the same item. */
type LevelClass = Frond.NodeClass<unknown, unknown, unknown, Item, undefined, unknown>;

const levelOf = (level: number, below: LevelClass | undefined): LevelClass =>
  class extends Frond.Node(
    {
      name: `Level${level}`,
      key: Frond.Key.structure<Item>(),
      result: Frond.Result.type<number>(),
      dependencies: Frond.Dependencies(
        (
          key: Item
        ): Readonly<
          Record<
            string,
            Frond.KeyedDependency<
              Frond.NodeClass<unknown, unknown, unknown, Item, undefined, unknown>
            >
          >
        > => (below === undefined ? {} : { below: Frond.Dependency.on(below, key) })
      ),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(level);
        },
        { timeout: "5 seconds" }
      ),
    }
  ) {};

const levels: Array<LevelClass> = [];
for (let level = 0; level < depth; level += 1) {
  levels.push(levelOf(level, levels[level - 1]));
}

const settingOf = (index: number) =>
  class extends Frond.Node(
    {
      name: `Setting${index}`,
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(index);
        },
        { timeout: "5 seconds" }
      ),
    }
  ) {};

const settingClasses = Array.from({ length: settings }, (_, index) => settingOf(index));

const main = async (): Promise<void> => {
  const before = heapUsed();
  const realm = Realm.make();
  const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "5 seconds" }));
  const session = runtime.handle(Session);
  const panelHandles = Array.from({ length: panels }, (_, id) => runtime.handle(Panel, { id }));
  const chainHandles = levels.flatMap((level) =>
    Array.from({ length: items }, (_, item) => runtime.handle(level, { item }))
  );
  const settingHandles = settingClasses.map((setting) => runtime.handle(setting));
  const reads = [
    session.read,
    ...panelHandles.map((handle) => handle.read),
    ...chainHandles.map((handle) => handle.read),
    ...settingHandles.map((handle) => handle.read),
  ];
  const readAll = () => run(Effect.all(reads, { concurrency: "unbounded", discard: true }));

  const filling = now();
  await readAll();
  const fill = round(now() - filling);
  const after = heapUsed();
  const instances = reads.length;

  // One sync read of each instance's state, each typed by its own handle.
  const peeks: ReadonlyArray<() => unknown> = [
    () => Realm.untracked(realm, (read) => read(session.state)),
    ...panelHandles.map((handle) => () => Realm.untracked(realm, (read) => read(handle.state))),
    ...chainHandles.map((handle) => () => Realm.untracked(realm, (read) => read(handle.state))),
    ...settingHandles.map((handle) => () => Realm.untracked(realm, (read) => read(handle.state))),
  ];
  const readingStates = now();
  const passes = 50;
  for (let pass = 0; pass < passes; pass += 1) {
    for (const peek of peeks) {
      peek();
    }
  }
  const syncStateReadUs = round(((now() - readingStates) * 1000) / (passes * peeks.length), 3);

  const top = runtime.handle(levels[depth - 1] as LevelClass, { item: 0 });
  const bottom = runtime.handle(levels[0] as LevelClass, { item: 0 });
  const panel = panelHandles[0] as (typeof panelHandles)[number];
  const readWarmUs = await perCallUs(2000, () => run(top.read));
  const operationUs = await perCallUs(2000, () => run(panel.operations.select()));
  const refreshUs = await perCallUs(2000, () => run(session.refresh()));

  const panelReads = panelHandles.map((handle) => handle.read);
  const evictFanIn = await timed(20, async () => {
    await run(session.evict);
    await run(Effect.all(panelReads, { concurrency: "unbounded", discard: true }));
  });
  const evictChain = await timed(50, async () => {
    await run(bottom.evict);
    await run(top.read);
  });
  const evicts = [
    session.evict,
    ...panelHandles.map((handle) => handle.evict),
    ...chainHandles.map((handle) => handle.evict),
    ...settingHandles.map((handle) => handle.evict),
  ];
  const evictAllAndRefill = await timed(5, async () => {
    await run(Effect.all(evicts, { concurrency: "unbounded", discard: true }));
    await readAll();
  });

  const stopping = now();
  await run(runtime.stop);
  const stop = round(now() - stopping);

  output(
    JSON.stringify({
      definitions: 2 + depth + settings,
      instances,
      fill,
      bytesPerInstance:
        before === undefined || after === undefined
          ? null
          : Math.round((after - before) / instances),
      syncStateReadUs,
      readWarmUs,
      operationUs,
      refreshUs,
      evictFanIn,
      evictChain,
      evictAllAndRefill,
      stop,
    })
  );
};

// A failed run exits nonzero where the host has a process, so a caller can tell it from a result.
main().catch((error: unknown) => {
  output(`benchmark failed: ${String(error)}`);
  if (host.process !== undefined) {
    host.process.exitCode = 1;
  }
});
