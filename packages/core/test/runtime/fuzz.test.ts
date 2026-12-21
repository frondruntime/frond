// Seeded property runs over the features the model test does not drive: declared timeouts,
// failure reports and their reporters, `busy` and `landedAt`, `runtime.inspect`'s copy of them, a
// runtime replaced by another mid-run as a host's hot reload does, and `Frond.Outcome.all`. Each
// run takes random steps through the public surface alone: reads, calls under each admission,
// refreshes, evicts, retries, workflows, and interrupts of any of them, settling now and then.
// At each settle it checks that no handle is `busy`, that `landedAt` is set exactly when a value
// is held and only ever moved forward, that `inspect` agrees with every handle, and that every
// failed or dead answer finds the report its classification promises through
// `Frond.Report.from`. Once a runtime stopped it checks that its reporter received each
// `report`-class report once and none of another class, every id prefixed with that runtime's id
// and counting up, every `at` in order, and that every event start has its end. A failure names
// its seed, so it replays; `FROND_FUZZ_SEEDS` runs more seeds than the gate's.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Data, Effect, Exit, Fiber } from "effect";
import { Frond } from "../../src/index";
import { random } from "../randomTestFixtures";

const seedCount = Number(Bun.env["FROND_FUZZ_SEEDS"] ?? 30);
const stepCount = 30;
/** Every body's timeout: long enough for a body that yields, short enough to keep runs quick. */
const timeout = "15 millis";

class Busy extends Data.TaggedError("Busy")<{ readonly retryIn: number }> {}
class Gone extends Data.TaggedError("Gone")<{ readonly resource: string }> {}

/** What one acquire, call or refresh does, as the seed scripts it. */
type Script = "succeed" | "yield" | "busy" | "gone" | "die" | "hang";
const scripts: ReadonlyArray<Script> = [
  "succeed",
  "succeed",
  "yield",
  "busy",
  "gone",
  "die",
  "hang",
];

/** Each class reached: `Busy` is reported, `Gone` expected, and a `TimedOut` reported. */
const classified = (effect: Effect.Effect<number, Busy | Gone>) =>
  Frond.Failure.classify(effect, {
    Busy: { recovery: "retry", report: "report" },
    Gone: { recovery: "terminal", report: "expected" },
  });

const scripted = (script: Script, value: number): Effect.Effect<number, Busy | Gone> =>
  classified(unclassified(script, value));

const unclassified = (script: Script, value: number): Effect.Effect<number, Busy | Gone> => {
  switch (script) {
    case "succeed":
      return Effect.succeed(value);
    case "yield":
      return Effect.as(Effect.yieldNow, value);
    case "busy":
      return Effect.fail(new Busy({ retryIn: 1 }));
    case "gone":
      return Effect.fail(new Gone({ resource: "quote" }));
    case "die":
      return Effect.die(new Error("quote wiring"));
    case "hang":
      return Effect.never;
  }
};

/** The nodes and the workflow of one run, whose bodies follow `next`, the seed's scripts. */
const declare = (next: () => Script) => {
  let made = 0;
  class Quote extends Frond.Node(
    {
      name: "Quote",
      key: Frond.Key.structure<{ readonly shard: number }>(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          made += 1;
          return yield* scripted(next(), ctx.key.shard * 1000 + made);
        },
        { timeout: timeout }
      ),
      operations: {
        bump: Frond.Operation(
          function* (ctx) {
            return yield* scripted(next(), ctx.result + 1);
          },
          { admission: "queue", timeout }
        ),
        poll: Frond.Operation(
          function* (ctx) {
            return yield* scripted(next(), ctx.result);
          },
          { admission: "join", timeout }
        ),
        latest: Frond.Operation(
          function* (ctx) {
            return yield* scripted(next(), ctx.result);
          },
          { admission: "latest", timeout }
        ),
        once: Frond.Operation(
          function* (ctx) {
            return yield* scripted(next(), ctx.result);
          },
          { admission: "reject", timeout }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* scripted(next(), 0);
        },
        { timeout }
      ),
    }
  ) {}

  class Board extends Frond.Node(
    {
      name: "Board",
      key: Frond.Key.structure<{ readonly shard: number }>(),
      result: Frond.Result.type<number>(),
      dependencies: Frond.Dependencies((key) => ({
        quote: Frond.Dependency.on(Quote, { shard: key.shard }),
      })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* scripted(next(), ctx.dependencies.quote.result);
        },
        { timeout: timeout }
      ),
    }
  ) {}

  const settle = Frond.Workflow.define({
    name: "settle",
    program: (runtime) => runtime.handle(Quote, { shard: 0 }).operations.bump(),
    recover: () => Effect.void,
  });
  return { Quote, Board, settle };
};

type Declared = ReturnType<typeof declare>;
type QuoteHandle = Frond.Handle<{ readonly result: number }> & {
  readonly operations: Record<
    "bump" | "poll" | "latest" | "once",
    () => Effect.Effect<number, Frond.ReadError>
  >;
  readonly refresh: (params?: { readonly page: number }) => Effect.Effect<void, Frond.ReadError>;
};

/** One runtime of a run, with what its reporter and its sink received. */
const started = async () => {
  const delivered: Array<Frond.Report> = [];
  const events: Array<Frond.RuntimeEvent> = [];
  const realm = Realm.make();
  const runtime = await Effect.runPromise(
    Frond.Runtime.start({
      closeTimeout: "30 seconds",
      realm,
      sinks: [
        {
          name: "fuzz.events",
          capacity: 100_000,
          receive: (event) =>
            Effect.sync(() => {
              events.push(event);
            }),
        },
      ],
      reporters: [
        {
          name: "fuzz.reports",
          capacity: 100_000,
          receive: (report) =>
            Effect.sync(() => {
              delivered.push(report);
            }),
        },
      ],
    })
  );
  return { runtime, realm, delivered, events };
};
type Started = Awaited<ReturnType<typeof started>>;

const turns = Effect.gen(function* () {
  for (let index = 0; index < 50; index += 1) {
    yield* Effect.yieldNow;
  }
});

/** One step's work, forked, with the node whose answer it is when it reads or calls one. */
interface Pending {
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  readonly node: "Quote" | "Board" | undefined;
}

/** What is wrong with an answer's report, by its classification; none when it holds. */
const answerFaults = (
  exit: Exit.Exit<unknown, unknown>,
  node: string | undefined
): Array<string> => {
  if (Exit.isSuccess(exit)) {
    return [];
  }
  const found = Cause.findErrorOption(exit.cause);
  if (found._tag === "None") {
    // An interrupt of the step's own fiber: no answer to check.
    return [];
  }
  const error = found.value as Frond.ReadError;
  const report = Frond.Report.from(error);
  const faults: Array<string> = [];
  switch (error._tag) {
    case "Interrupted":
      if (report !== undefined) {
        faults.push("an Interrupted answer has a report");
      }
      return faults;
    case "Defect":
      if (report?.code !== "frond/defect" || report.outcome !== "Defect") {
        faults.push(`a Defect answer's report is ${report?.code}`);
      }
      if (node !== undefined && report?.node?.name !== node) {
        faults.push(`a ${node} Defect's report names ${report?.node?.name}`);
      }
      return faults;
    case "Failed": {
      const failure = error.failure;
      if (failure instanceof Frond.TimedOut || failure instanceof Busy || failure instanceof Gone) {
        const expected = failure instanceof Gone ? "expected" : "report";
        if (report?.code !== failure._tag || report.report !== expected) {
          faults.push(`a ${failure._tag} answer's report is ${report?.code}/${report?.report}`);
        }
        if (node !== undefined && report?.node?.name !== node) {
          faults.push(`a ${node} ${failure._tag}'s report names ${report?.node?.name}`);
        }
      }
      return faults;
    }
  }
};

/** What is wrong with the handles' and the inspection's busy, landedAt and state at a settle. */
const settledFaults = (
  at: Started,
  handles: ReadonlyArray<Frond.Handle<{ readonly result: number }>>,
  landings: Map<Frond.Handle<{ readonly result: number }>, number>
): Array<string> => {
  const faults: Array<string> = [];
  const { runtime, realm } = at;
  for (const handle of handles) {
    const { busy, landedAt, state } = Realm.untracked(realm, (read) => ({
      busy: read(handle.busy),
      landedAt: read(handle.landedAt),
      state: read(handle.state),
    }));
    if (busy) {
      faults.push(`busy at a settle in state ${state._tag}`);
    }
    if ((landedAt !== undefined) !== (state._tag === "Ready")) {
      faults.push(`landedAt ${landedAt} in state ${state._tag}`);
    }
    const before = landings.get(handle);
    if (landedAt !== undefined) {
      if (before !== undefined && landedAt < before) {
        faults.push(`landedAt moved back from ${before} to ${landedAt}`);
      }
      landings.set(handle, landedAt);
    }
  }
  for (const entry of runtime.inspect()) {
    if (entry.busy) {
      faults.push(`inspect reads ${entry.node} ${entry.keyText} busy at a settle`);
    }
    if ((entry.landedAt !== undefined) !== (entry.state === "Ready")) {
      faults.push(`inspect reads landedAt ${entry.landedAt} in state ${entry.state}`);
    }
  }
  return faults;
};

const anyBusy = (
  at: Started,
  handles: ReadonlyArray<Frond.Handle<{ readonly result: number }>>
): boolean =>
  handles.some((handle) => Realm.untracked(at.realm, (read) => read(handle.busy))) ||
  at.runtime.inspect().some((entry) => entry.busy);

/** What is wrong with what a stopped runtime delivered and emitted. */
const stoppedFaults = (at: Started, seen: ReadonlySet<Frond.Report>): Array<string> => {
  const faults: Array<string> = [];
  const { runtime, delivered, events } = at;
  const ids = new Set<string>();
  let last = 0;
  let lastAt = 0;
  for (const report of delivered) {
    if (report.report !== "report") {
      faults.push(`delivered a ${report.report} report`);
    }
    // Only `Busy` and `TimedOut` are reported and a defect always is: a dependent answers its
    // dependency's report, never one of its own, and an expected failure reaches no reporter.
    if (report.code !== "Busy" && report.code !== "TimedOut" && report.code !== "frond/defect") {
      faults.push(`delivered a ${report.code} report for ${report.node?.name}`);
    }
    if (ids.has(report.id)) {
      faults.push(`delivered ${report.id} twice`);
    }
    ids.add(report.id);
    const [prefix, count] = [
      report.id.slice(0, report.id.lastIndexOf(":")),
      Number(report.id.slice(report.id.lastIndexOf(":") + 1)),
    ];
    if (prefix !== runtime.id || report.runtime !== runtime.id) {
      faults.push(`report ${report.id} is not of runtime ${runtime.id}`);
    }
    if (count <= last) {
      faults.push(`report ${report.id} after ${last}`);
    }
    last = count;
    if (report.at < lastAt) {
      faults.push(`report ${report.id} at ${report.at} before ${lastAt}`);
    }
    lastAt = report.at;
  }
  for (const report of seen) {
    if (report.runtime === runtime.id && report.report === "report" && !ids.has(report.id)) {
      faults.push(`report ${report.id} (${report.code}) was found but never delivered`);
    }
  }
  const open = new Map<string, number>();
  for (const event of events) {
    const tag = event._tag;
    const where =
      "keyText" in event
        ? `${event.node} ${event.keyText}:${"job" in event ? `job ${event.job}` : "run" in event ? `run ${event.run}` : event.incarnation}`
        : `workflow ${"run" in event ? event.run : ""}`;
    const kind = tag.replace(/Started$|Ended$/, "");
    if (tag.endsWith("Started")) {
      open.set(`${kind} ${where}`, (open.get(`${kind} ${where}`) ?? 0) + 1);
    } else if (tag.endsWith("Ended") && tag !== "IncarnationEnded") {
      const count = open.get(`${kind} ${where}`) ?? 0;
      if (count === 0) {
        faults.push(`${tag} ${where} with no start`);
      } else if (count === 1) {
        open.delete(`${kind} ${where}`);
      } else {
        open.set(`${kind} ${where}`, count - 1);
      }
    }
  }
  for (const key of open.keys()) {
    faults.push(`${key} started and never ended`);
  }
  return faults;
};

const fuzz = async (seed: number): Promise<Array<string>> => {
  const choose = random(seed);
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(choose() * from.length)] as T;
  const declared: Declared = declare(() => pick(scripts));
  const faults: Array<string> = [];
  const seen = new Set<Frond.Report>();
  let current = await started();
  const runtimes: Array<Started> = [current];
  let pending: Array<Pending> = [];
  let handles: Array<Frond.Handle<{ readonly result: number }>> = [];
  const landings = new Map<Frond.Handle<{ readonly result: number }>, number>();
  // A hot reload in half the seeds: a new runtime takes over mid-run, then the old one stops.
  const swapAt = seed % 2 === 0 ? Math.floor(stepCount / 2) : -1;

  const handleOf = (
    name: "Quote" | "Board",
    shard: number
  ): Frond.Handle<{ readonly result: number }> => {
    const handle =
      name === "Quote"
        ? current.runtime.handle(declared.Quote, { shard })
        : current.runtime.handle(declared.Board, { shard });
    if (!handles.includes(handle as Frond.Handle<{ readonly result: number }>)) {
      handles.push(handle as Frond.Handle<{ readonly result: number }>);
    }
    return handle as Frond.Handle<{ readonly result: number }>;
  };

  const settleAll = async (): Promise<void> => {
    for (const each of pending) {
      const exit = await Effect.runPromise(Fiber.await(each.fiber));
      for (const fault of answerFaults(exit, each.node)) {
        faults.push(fault);
      }
      if (Exit.isFailure(exit)) {
        const found = Cause.findErrorOption(exit.cause);
        const report = found._tag === "Some" ? Frond.Report.from(found.value) : undefined;
        if (report !== undefined) {
          seen.add(report);
        }
      }
    }
    pending = [];
    await Effect.runPromise(turns);
    // Work a caller left still runs to its end, bounded by its timeout, so the runtime is given
    // several timeouts' time to go quiet before a handle still busy counts.
    for (let wait = 0; wait < 20 && anyBusy(current, handles); wait += 1) {
      await Effect.runPromise(Effect.sleep("5 millis"));
      await Effect.runPromise(turns);
    }
    faults.push(...settledFaults(current, handles, landings));
  };

  const fork = (effect: Effect.Effect<unknown, unknown>, node: Pending["node"]): void => {
    pending.push({ fiber: Effect.runFork(effect), node });
  };

  for (let step = 0; step < stepCount; step += 1) {
    if (step === swapAt) {
      await settleAll();
      const next = await started();
      runtimes.push(next);
      const old = current;
      current = next;
      handles = [];
      await Effect.runPromise(old.runtime.stop);
      await Effect.runPromise(turns);
      // A handle of the stopped runtime answers Stopped and files nothing.
      const stale = old.runtime.handle(declared.Quote, { shard: 0 });
      const exit = await Effect.runPromise(Effect.exit(stale.read));
      const error = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : undefined;
      if (error?._tag !== "Some" || (error.value as Frond.ReadError)._tag !== "Interrupted") {
        faults.push("a stopped runtime's read did not answer Interrupted");
      }
    }
    const name = pick(["Quote", "Quote", "Board"] as const);
    const handle = handleOf(name, pick([0, 1]));
    const action = pick([
      "read",
      "read",
      "call",
      "call",
      "refresh",
      "evict",
      "retry",
      "workflow",
      "interrupt",
      "settle",
    ] as const);
    switch (action) {
      case "read":
        fork(handle.read, name);
        break;
      case "call":
        if (name === "Quote") {
          const operation = pick(["bump", "poll", "latest", "once"] as const);
          fork((handle as unknown as QuoteHandle).operations[operation](), name);
        } else {
          fork(handle.read, name);
        }
        break;
      case "refresh":
        if (name === "Quote") {
          fork((handle as unknown as QuoteHandle).refresh(pick([{ page: 2 }, undefined])), name);
        }
        break;
      case "evict":
        fork(handle.evict, undefined);
        break;
      case "retry":
        fork(handle.retry, undefined);
        break;
      case "workflow":
        fork(current.runtime.workflow(declared.settle), "Quote");
        break;
      case "interrupt": {
        const victim = pending.length === 0 ? undefined : pick(pending);
        if (victim !== undefined) {
          Effect.runFork(Fiber.interrupt(victim.fiber));
        }
        break;
      }
      case "settle":
        await settleAll();
        break;
    }
  }
  await settleAll();
  await Effect.runPromise(current.runtime.stop);
  await Effect.runPromise(turns);
  for (const each of runtimes) {
    faults.push(...stoppedFaults(each, seen));
  }
  return faults;
};

describe("seeded property runs", () => {
  test(`hold over ${seedCount} seeds`, async () => {
    const failed: Array<string> = [];
    for (let seed = 1; seed <= seedCount; seed += 1) {
      const faults = await fuzz(seed);
      if (faults.length > 0) {
        failed.push(`seed ${seed}: ${faults.slice(0, 5).join("; ")}`);
      }
    }
    expect(failed).toEqual([]);
  }, 120_000);
});

describe("Frond.Outcome.all", () => {
  type AnyOutcome = Frond.Outcome<number, string>;
  const outcomeOf = (choose: () => number, index: number): AnyOutcome => {
    const roll = choose();
    if (roll < 0.7) {
      return { _tag: "Success", value: index };
    }
    if (roll < 0.8) {
      return { _tag: "Failure", error: `failure ${index}` };
    }
    if (roll < 0.9) {
      return { _tag: "Defect", defect: `defect ${index}` };
    }
    return { _tag: "Interrupted", reason: "Evicted" } as AnyOutcome;
  };

  test("answers the first non-success, else every value, alike for a tuple, an iterable and a record", () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const choose = random(seed);
      const length = Math.floor(choose() * 6);
      const outcomes = Array.from({ length }, (_, index) => outcomeOf(choose, index));
      const first = outcomes.find((outcome) => outcome._tag !== "Success");
      const values = outcomes.map((outcome) => (outcome._tag === "Success" ? outcome.value : -1));
      const expected = first ?? { _tag: "Success", value: values };

      expect(Frond.Outcome.all(outcomes)).toEqual(expected as never);
      // An iterable is read one member at a time and stops at the first non-success.
      let read = 0;
      const iterable = {
        *[Symbol.iterator]() {
          for (const outcome of outcomes) {
            read += 1;
            yield outcome;
          }
        },
      };
      const fromIterable = Frond.Outcome.all(iterable);
      expect(fromIterable).toEqual(expected as never);
      expect(read).toBe(first === undefined ? length : outcomes.indexOf(first) + 1);
      if (first !== undefined) {
        expect(fromIterable).toBe(first as never);
      }
      const record = Object.fromEntries(outcomes.map((outcome, index) => [`k${index}`, outcome]));
      const fromRecord = Frond.Outcome.all(record);
      const keyed = Object.fromEntries(values.map((value, index) => [`k${index}`, value]));
      expect(fromRecord).toEqual((first ?? { _tag: "Success", value: keyed }) as never);
    }
  });
});
