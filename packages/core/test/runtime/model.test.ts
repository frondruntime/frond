// A seeded model of the runtime and its glue: random interleavings of reads, calls under each
// admission, interrupts of either, evicts, handles taken mid-run, a stop late in half the runs (its caller sometimes interrupted, or an
// acquire body interrupted by its own shutdown), acquire outcomes, a watcher
// that throws and an outside fiber that posts, over several node classes on one runtime. Each run
// checks that every reader is answered, that a read begun after `stop` answers `Stopped`, that a
// class keeps one handle per key, however the key object is spelled, that no acquire starts once `stop` began, that every scope an acquire
// opened is closed exactly once by the time `stop` returns, that no acquire starts while an
// earlier scope of its instance is still closing, that nothing reaches the reporter but the
// watcher's own defect, that an acquire's or a body's defect is answered as a `Defect` and never
// as a `Failed`, and that no reader's continuation runs on a job's stack. For calls, it
// checks that every caller is answered, a call begun after `stop` answers `Stopped`, no two bodies
// of one instance run at once, no body starts on a job's stack or once `stop` began, every body
// reads the result of an incarnation still open and has ended before that incarnation's scope
// closes, and no caller's continuation runs on a job's stack. Every class declares params and a
// refresh, called with whole params or with none; a refresh body counts as a body for each check
// above, and the run checks that a node with a value takes new params only from the refresh body
// that last succeeded on it, that a page a refresh body writes with `ctx.update` shows only once
// that body succeeded, and that a write to a refresh's params after its call reaches no body and
// no params. Two operations take a page, under `join` and `latest`: the run checks that a
// caller answered with a value was answered by a body that ran with its own page, that a write
// to the input after its call reaches no body, and that a token each body writes into its journal
// stage shows only once that body succeeded. A fourth, `optimistic`, shows the token its body
// writes into an optimistic stage while the body runs: the run checks that a shown token is never one of a body that ended
// without succeeding, and that once `stop` returned only a succeeded one shows. A fifth takes a ticket that is not plain data,
// under `join`: its body must run with the caller's own ticket, and a caller is answered with its
// own ticket's page, so only a call with the same ticket joins it. Each class is keyed by a shard, and
// each of its instances depends on a seeded set of the classes before it, at a shard its own key
// names, so the declarations stay acyclic. Some steps read a folder whose parent, at the next
// shard, names it back through its key alone: each such read must be refused as that cycle, by
// its path, before any body runs, or answered `Stopped` once stop reached it. The run checks that
// no scope a dependent read closes before the dependent's own, and that no dependent is ever
// committed `Ready` over a dependency incarnation other than the one it read, until `stop` begins. In a third of the seeds
// some classes are replaced by a fake without dependencies, as a test replaces them: every check above
// holds through the fake, and the run checks that a replaced class only ever runs its fake's
// bodies, and an unreplaced class only its own. Every acquire and live run subscribes to one
// channel, which the host and the operation bodies publish an increasing count on: the run checks
// that no consumer runs on a job's stack, that each consumer sees its values in order, that none
// sees a value published once its owner's close began, that every acquire's consumer completes by
// the end of `stop`, and that the host's subscription sees every value published before `stop`
// began, in order, and then completes. The host reads the runtime's events too: the run checks
// that their consumer never runs on a job's stack, that their seq counts up from 1 with no gap,
// that every start has exactly one end and no end comes without its start, that each incarnation
// acquired ends once and only after its acquire started, and that the stream completes by the end
// of `stop`. A tracer in the runtime's context keeps every span: the run checks that each one has
// ended by the end of `stop`, carries the runtime's id, and matches a start event's work and ids
// one to one, and that only a call's span has a parent. It counts the ends too: as many acquires,
// bodies and live runs end as `Defect` as the model made die, and some acquire finalizers die, so a
// close ends as `Defect` at least once for each of those and at most once for each finalizer that
// died. A sink that blocks for good on a seed-chosen event must be released once `stop` returns.
// The sink and the reporter are classes, as an app writes them: the reporter must have received
// reports whenever a reader, a caller or a workflow caller was answered with one.
// After every step until `stop`, `runtime.inspect` must agree with every handle's state, params and
// refresh state, and name each instance once, in order, linked only to the instances its key
// declares; once `stop` returned it answers none. Some steps retry the node they took, from a
// stream of their own, so a retry lands on a node in any state, a failed dependent's chain
// included: every check above holds through it, and every retry answers with no failure. Some steps
// start a workflow, a call then an evict that sometimes fails, interrupts itself or dies with what
// its call failed with, of one of two definitions with an input that is often the run before's,
// so runs join and queue, and sometimes its caller leaves: the run checks that no two programs run
// at once, none starts once `stop` began, `recover` runs only after a failure or a death and never
// once `stop` began, no program outlives `stop`, every workflow caller is answered, `Stopped` after
// `stop` began (a run handed an input its definition's schema refuses included, which otherwise
// dies and starts no program), and each one answered with a failure or a defect has its occurrence's report: its
// call's when the program died with that call's answer, the run's own otherwise, a
// self-interruption included. Some steps
// take a handle of a second class under a model class's name, which throws its `TypeError` and
// changes nothing. A failure names its seed, so it replays.
import { describe, expect, test } from "bun:test";
import { Box, Realm, Source } from "@frondruntime/sorus-effect";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Schema,
  Scope,
  Stream,
  Tracer,
} from "effect";
import { TestClock } from "effect/testing";
import { DependencyCycle } from "../../src/dependency";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { type Definition, refreshName } from "../../src/node";
import { isFiled } from "../../src/report";
import type { ReadError } from "../../src/runtime/answer";
import { makeRuntime, replacementKey } from "../../src/runtime/runtime";
import { Testing } from "../../src/testing";
import { random } from "../randomTestFixtures";
import { host, open, release, run, turns } from "./runtimeTestFixtures";

const classCount = 3;
/** How many keys each class is taken under; an instance is one class at one shard. */
const shardCount = 2;
const stepCount = 40;
/** How many turns the readers get, once the runtime's stop returns, to all be answered. */
const livenessTurns = 200;

interface Reader {
  readonly fiber: Fiber.Fiber<unknown, ReadError>;
  interrupted: boolean;
  /** Whether `stop` had begun when the read or call started, so it must answer `Stopped`. */
  readonly afterStop: boolean;
}
/**
 * How a workflow program ends after its call and evict: as it should, with a failure of its own,
 * by interrupting itself, or by dying with what its call failed with, as `Effect.orDie` makes one.
 */
type WorkflowEnding = "returns" | "fails" | "interrupts" | "dies";
const endingOf = (roll: number): WorkflowEnding =>
  roll < 0.3 ? "fails" : roll < 0.4 ? "interrupts" : roll < 0.5 ? "dies" : "returns";
/** A workflow's caller, with how the program of the run it called ends. */
interface WorkflowCaller extends Reader {
  readonly ending: WorkflowEnding;
  /** Whether its input is one the definition's schema refuses. */
  readonly refused: boolean;
}
type A = number;
interface Shard {
  readonly shard: number;
  // Only ever `undefined`, so a spelling that names the field names the same key.
  readonly note?: undefined;
}
interface Page {
  readonly page: number;
}
/** The page the model writes to a refresh's params once it is called; no refresh may see it. */
const writtenLater = 99;
/**
 * The params a refresh is called with: page 1, page 2, none, which fetches again, or the next page
 * after the params that landed when its turn comes.
 */
const nextPage = (landed: Page): Page => ({ page: landed.page + 1 });
const refreshParams: ReadonlyArray<Page | undefined | typeof nextPage> = [
  { page: 1 },
  { page: 2 },
  undefined,
  nextPage,
];
/** The inputs an operation that takes a page is called with. */
const pages: ReadonlyArray<Page> = [{ page: 1 }, { page: 2 }];
/**
 * An input that is not plain data, since it holds a callback: the body runs with the caller's own
 * object, and a `join` call joins only a call made with the same object.
 */
interface Ticket {
  readonly page: number;
  readonly onDone: () => void;
}
/**
 * The tickets an operation that takes one is called with, the same objects across a run, each with
 * a page of its own, so a caller answered with another ticket's page joined a call it should not.
 */
const tickets: ReadonlyArray<Ticket> = [
  { page: 3, onDone: () => undefined },
  { page: 4, onDone: () => undefined },
  { page: 5, onDone: () => undefined },
];

/** A read the runtime's stop answered. */
const isStopped = (exit: Exit.Exit<unknown, unknown>): boolean =>
  Exit.isFailure(exit) &&
  Option.getOrUndefined(Cause.findErrorOption(exit.cause)) !== undefined &&
  (Option.getOrUndefined(Cause.findErrorOption(exit.cause)) as { readonly reason?: unknown })
    .reason === "Stopped";

const isWatchDefect = (error: unknown): boolean =>
  error instanceof Error && error.message === "watch defect";

/** The values the model's acquires and bodies die with. */
// A body that interrupts itself answers its callers with what its cleanup died with.
const isProbeDefect = (value: unknown): boolean =>
  value === "acquire defect" ||
  value === "body defect" ||
  (typeof value === "string" && value.startsWith("call cleanup defect "));

/** The failure some failed acquires fail with, which its class silences by its own method. */
class Hushed {
  readonly _tag = "Hushed";
  [Frond.Failure.classification](): Frond.Failure.Classification<Hushed> {
    return { recovery: "unknown", report: "silent" };
  }
}
const hushed = new Hushed();

/** The failure some failed calls fail with, which a wrap in the body silences. */
class Muted {
  readonly _tag = "Muted";
}
const muted = new Muted();

/** The failure a chain of `DependencyFailed` was made for, at its root. */
const rootOf = (failure: unknown): unknown =>
  failure instanceof Frond.DependencyFailed ? rootOf(failure.failure) : failure;

/** The channel the model publishes on: an increasing count, so order is checked by value. */
const counts = Frond.Channel.define<number>("model.counts");

/**
 * What is wrong with a run's events: a gap in `seq`, a start with no end or two, an end with no
 * start before it, an acquired incarnation that never ended or ended twice, or a validity change
 * that does not move its incarnation's value from the state its last change left: each
 * incarnation's value lands Current, so its changes alternate from Stale.
 */
const eventFaults = (events: ReadonlyArray<Frond.RuntimeEvent>): ReadonlyArray<string> => {
  const faults: Array<string> = [];
  const open = new Set<string>();
  const acquired = new Map<string, number>();
  const validity = new Map<string, string>();
  events.forEach((event, index) => {
    if (event.seq !== index + 1) {
      faults.push(`seq ${event.seq} at ${index + 1}`);
    }
    let key: string;
    if (event._tag === "WorkflowStarted" || event._tag === "WorkflowEnded") {
      key = `workflow ${event.run}`;
    } else {
      const at = `${event.node} ${event.keyText}`;
      switch (event._tag) {
        case "AcquireStarted":
          acquired.set(`${at} ${event.incarnation}`, 0);
          key = `acquire ${at} ${event.job}`;
          break;
        case "AcquireEnded":
          key = `acquire ${at} ${event.job}`;
          break;
        case "CallStarted":
        case "CallEnded":
          key = `call ${at} ${event.job}`;
          break;
        case "CloseStarted":
        case "CloseEnded":
          key = `close ${at} ${event.job}`;
          break;
        case "LiveStarted":
        case "LiveEnded":
          key = `live ${at} ${event.incarnation} ${event.run}`;
          break;
        case "IncarnationEnded": {
          const ends = acquired.get(`${at} ${event.incarnation}`);
          if (ends === undefined) {
            faults.push(`incarnation ${at} ${event.incarnation} ended before its acquire started`);
          } else {
            acquired.set(`${at} ${event.incarnation}`, ends + 1);
          }
          return;
        }
        case "ValidityChanged": {
          const incarnation = `${at} ${event.incarnation}`;
          if ((validity.get(incarnation) ?? "Current") === event.validity) {
            faults.push(`incarnation ${incarnation} changed to ${event.validity} from itself`);
          }
          if (!acquired.has(incarnation)) {
            faults.push(`incarnation ${incarnation} changed validity before its acquire started`);
          }
          validity.set(incarnation, event.validity);
          return;
        }
      }
    }
    if (event._tag.endsWith("Started")) {
      if (open.has(key)) {
        faults.push(`${key} started twice`);
      }
      open.add(key);
    } else if (!open.delete(key)) {
      faults.push(`${key} ended with no start open`);
    }
  });
  for (const key of open) {
    faults.push(`${key} never ended`);
  }
  for (const [incarnation, ends] of acquired) {
    if (ends !== 1) {
      faults.push(`incarnation ${incarnation} ended ${ends} times`);
    }
  }
  return faults;
};

/** The span name and the attributes each start event's work must have. */
const spanOf = (runtimeId: string, event: Frond.RuntimeEvent): string | undefined => {
  if (event._tag === "WorkflowStarted") {
    return workflowSpanOf(runtimeId, "Frond.workflow", event.workflow, event.run);
  }
  if (!("node" in event)) {
    return undefined;
  }
  const at = {
    "frond.runtime.id": runtimeId,
    "frond.node": event.node,
    "frond.incarnation": event.incarnation,
  };
  switch (event._tag) {
    case "AcquireStarted":
      return JSON.stringify(["Frond.acquire", { ...at, "frond.job": event.job }]);
    case "CallStarted":
      return JSON.stringify([
        "Frond.call",
        { ...at, "frond.job": event.job, "frond.call": event.call },
      ]);
    case "LiveStarted":
      return JSON.stringify(["Frond.live", { ...at, "frond.live.run": event.run }]);
    case "CloseStarted":
      return JSON.stringify(["Frond.close", { ...at, "frond.job": event.job }]);
    default:
      return undefined;
  }
};

/** The text of a workflow run's program or recover span. */
const workflowSpanOf = (runtimeId: string, name: string, workflow: string, run: number): string =>
  JSON.stringify([
    name,
    { "frond.runtime.id": runtimeId, "frond.workflow": workflow, "frond.workflow.run": run },
  ]);

/** The work an event starts or ends, by the ids its start and its end share. */
const workOf = (event: Frond.RuntimeEvent): string | undefined => {
  switch (event._tag) {
    case "AcquireStarted":
    case "AcquireEnded":
      return `acquire ${event.node} ${event.keyText} ${event.job}`;
    case "CallStarted":
    case "CallEnded":
      return `call ${event.node} ${event.keyText} ${event.job}`;
    case "CloseStarted":
    case "CloseEnded":
      return `close ${event.node} ${event.keyText} ${event.job}`;
    case "LiveStarted":
    case "LiveEnded":
      return `live ${event.node} ${event.keyText} ${event.incarnation} ${event.run}`;
    case "WorkflowStarted":
    case "WorkflowEnded":
      return `workflow ${event.run}`;
    case "IncarnationEnded":
    case "ValidityChanged":
      return undefined;
  }
};

/**
 * What is wrong with a run's spans: one still open, one that carries a success value,
 * one whose work no start event names or that another span already took, one other than a call's
 * that has a parent, or work that ran with no span: a close, or work that did not end interrupted.
 * Work interrupted before its first turn has a start event and no span.
 */
const spanFaults = (
  runtimeId: string,
  spans: ReadonlyArray<Tracer.Span>,
  events: ReadonlyArray<Frond.RuntimeEvent>
): ReadonlyArray<string> => {
  // Each start's span text, by its work, and whether its work ran, read from its end.
  const textOf = new Map<string, string>();
  const ran = new Map<string, boolean>();
  for (const event of events) {
    const work = workOf(event);
    const expected = spanOf(runtimeId, event);
    if (work === undefined) {
      continue;
    }
    if (expected !== undefined) {
      textOf.set(work, expected);
      ran.set(expected, event._tag === "CloseStarted");
    } else if ("end" in event && event.end !== "Interrupted") {
      const text = textOf.get(work);
      if (text !== undefined) {
        ran.set(text, true);
      }
    }
    // A recover has no start event: its run's end says whether it started and how it ended.
    if (event._tag === "WorkflowEnded" && event.recover !== "NotRun") {
      ran.set(
        workflowSpanOf(runtimeId, "Frond.recover", event.workflow, event.run),
        event.recover !== "Interrupted"
      );
    }
  }
  const faults: Array<string> = [];
  for (const span of spans) {
    const text = JSON.stringify([
      span.name,
      Object.fromEntries(
        [...span.attributes].sort(([left], [right]) => order(left) - order(right))
      ),
    ]);
    if (span.status._tag !== "Ended") {
      faults.push(`${text} never ended`);
    } else if (Exit.isSuccess(span.status.exit) && span.status.exit.value !== undefined) {
      faults.push(`${text} kept a success value`);
    }
    if (span.name !== "Frond.call" && Option.isSome(span.parent)) {
      faults.push(`${text} has a parent`);
    }
    if (ran.delete(text) === false) {
      faults.push(`${text} matches no start event, or another span took it`);
    }
  }
  for (const [text, didRun] of ran) {
    if (didRun) {
      faults.push(`${text} ran with no span`);
    }
  }
  return faults;
};

/** The order `spanOf` writes the attributes in, so a span's text compares with an event's. */
const attributeOrder = [
  "frond.runtime.id",
  "frond.node",
  "frond.incarnation",
  "frond.job",
  "frond.call",
  "frond.live.run",
  "frond.workflow",
  "frond.workflow.run",
];
const order = (key: string): number => attributeOrder.indexOf(key);

/** How many of each kind of work the model made die, which its events must end as `Defect`. */
interface Died {
  readonly acquires: number;
  readonly bodies: number;
  readonly liveRuns: number;
  /** The acquire finalizers that died, each in the close of its own incarnation. */
  readonly acquireFinalizers: number;
  /** The live finalizers that died, in a close or in a run's own end. */
  readonly liveFinalizers: number;
}

/**
 * What is wrong with a run's ends: a count of `Defect` ends that is not the work the model made
 * die, or a count of `Defect` closes outside the finalizers that died.
 */
const endFaults = (
  events: ReadonlyArray<Frond.RuntimeEvent>,
  died: Died
): ReadonlyArray<string> => {
  const defects = (tag: Frond.RuntimeEvent["_tag"]): number =>
    events.filter((event) => event._tag === tag && "end" in event && event.end === "Defect").length;
  const faults: Array<string> = [];
  const counted = [
    ["AcquireEnded", died.acquires],
    ["CallEnded", died.bodies],
    ["LiveEnded", died.liveRuns],
  ] as const;
  for (const [tag, expected] of counted) {
    if (defects(tag) !== expected) {
      faults.push(`${defects(tag)} ${tag} as Defect for ${expected} that died`);
    }
  }
  const closes = defects("CloseEnded");
  if (closes < died.acquireFinalizers) {
    faults.push(`${closes} CloseEnded as Defect for ${died.acquireFinalizers} acquire finalizers`);
  }
  if (closes > died.acquireFinalizers + died.liveFinalizers) {
    faults.push(`${closes} CloseEnded as Defect for fewer finalizers that died`);
  }
  return faults;
};

const runModel = async (seed: number): Promise<void> => {
  const next = random(seed);
  // A stream of its own for the choices added after the model's first seeds were tuned, so adding
  // one leaves every earlier choice, and so every earlier interleaving, as it was.
  const nextAdded = random(seed + 100_000);
  // Whether a read goes through an earlier handle, and which, from a stream of its own.
  const nextEarlier = random(seed + 800_000);
  // The retry's own stream, so the retries leave every other choice as it was.
  const nextRetry = random(seed + 300_000);
  // The stream that picks which acquire finalizers die, so it leaves every other choice as it was.
  const nextFinalizer = random(seed + 400_000);
  // The stream that picks which waiting live runs clean up with a defect when they are interrupted,
  // so it leaves every other choice as it was.
  const nextLiveCleanup = random(seed + 500_000);
  // The workflows' own stream, so starting them leaves every other choice as it was.
  const nextWorkflow = random(seed + 600_000);
  // The stream that picks which failed acquires fail with a failure their entry silences, so it
  // leaves every other choice as it was.
  const nextHushed = random(seed + 700_000);
  // The stream that picks which operation bodies clean up with a defect when they are interrupted,
  // so it leaves every other choice as it was.
  const nextCallCleanup = random(seed + 900_000);
  // The stream that picks when a read is left and its instance evicted, so it leaves every other
  // choice as it was.
  const nextAbandon = random(seed + 900_000);
  // The stream that picks when an instance is marked stale, so it leaves every other choice as it
  // was.
  const nextStale = random(seed + 1_000_000);
  // The stream that picks when an instance's refresh writes are locked or unlocked, so it leaves
  // every other choice as it was.
  const nextLock = random(seed + 1_100_000);
  // The stream that picks which queued operations mark their node current, as a body that wrote
  // the server's fresh value does, so it leaves every other choice as it was.
  const nextCurrent = random(seed + 1_200_000);
  // The stream that picks when a second class under a model class's name takes a handle, so it
  // leaves every other choice as it was.
  const nextImpostor = random(seed + 1_300_000);
  // The stream that picks when a folder whose parent names it back is read, so it leaves every
  // other choice as it was.
  const nextLoop = random(seed + 1_400_000);
  // The stream that picks which interrupted operation bodies hold their cleanup until a later
  // step, so it leaves every other choice as it was.
  const nextHeldCleanup = random(seed + 1_500_000);
  // The stream that picks when an evict is followed by two numbered calls, the second issued by a
  // watcher, so it leaves every other choice as it was.
  const nextOrdered = random(seed + 1_600_000);
  // The stream that picks which superseding page operations mark their node through their own
  // validity, and in which order, so it leaves every other choice as it was.
  const nextWord = random(seed + 1_700_000);
  // The stream that picks which runs come to rest before `stop`, so it leaves every other choice
  // as it was.
  const nextRest = random(seed + 1_800_000);
  // The stream that picks which optimistic bodies fork their stage into a scope that outlives the
  // call, so it leaves every other choice as it was.
  const nextOutlive = random(seed + 2_000_000);
  // The stream that picks which page bodies register a finalizer inside their stage that opens a
  // stage of its own, so it leaves every other choice as it was.
  const nextSectionFinalizer = random(seed + 2_100_000);
  // The stream that picks which of those register it inside a stage nested in their own, so it
  // leaves every other choice as it was.
  const nextNestedFinalizer = random(seed + 2_200_000);
  const pick = <T>(items: ReadonlyArray<T>): T | undefined =>
    items[Math.floor(next() * items.length)];

  const failures: Array<unknown> = [];
  const realm = Realm.make({
    onError: (error) => {
      throw error;
    },
  });
  const scheduler = await Effect.runPromise(makeScheduler((error) => failures.push(error)));
  // The definition each replaced class runs, filled once the classes are made and before any handle
  // is taken.
  const replacements = new Map<object, Definition<unknown, unknown>>();
  // A sink that blocks for good in the receive of a seed-chosen event, which stop must end. It is
  // a class, as an app writes one, so its `receive` reads its own fields through `this`.
  const blocksAt = 1 + Math.floor(random(seed + 200_000)() * 60);
  class Blocking implements Frond.Sink {
    readonly name = "blocking";
    blocked = false;
    released = false;
    receive(event: Frond.RuntimeEvent): Effect.Effect<void> {
      return event.seq < blocksAt
        ? Effect.void
        : Effect.ensuring(
            Effect.andThen(
              Effect.sync(() => {
                this.blocked = true;
              }),
              Effect.never
            ),
            Effect.sync(() => {
              this.released = true;
            })
          );
    }
  }
  const blocking = new Blocking();
  // Every span the runtime makes, from a tracer in the context it is started in, inside a span of
  // the host's that no span of the runtime's work hangs off.
  const spans: Array<Tracer.Span> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  // Every report the runtime delivers, which must each arrive once and be of the `report` class.
  // The reporter is a class, as an app writes one, so its `receive` reads its own field.
  class Delivered implements Frond.Reporter {
    readonly name = "delivered";
    readonly received: Array<Frond.Report> = [];
    receive(report: Frond.Report): Effect.Effect<void> {
      return Effect.sync(() => {
        this.received.push(report);
      });
    }
  }
  const reporter = new Delivered();
  const delivered = reporter.received;
  const runtime = await Effect.runPromise(
    Effect.withSpan(
      Effect.provideService(
        makeRuntime({
          closeTimeout: "30 seconds",
          realm,
          scheduler,
          replacements,
          sinks: [blocking],
          reporters: [reporter],
        }),
        Tracer.Tracer,
        tracer
      ),
      "host"
    )
  );

  // The last count published, and each count published before `stop` began, which the host's
  // subscription must see.
  let published = 0;
  const mustArrive: Array<number> = [];
  const publishNext = (publish: Frond.Publish): void => {
    published += 1;
    if (!stopBegun) {
      mustArrive.push(published);
    }
    publish(counts, published);
  };
  // Consumes `values` as `owner` and checks each value it sees: off any job's stack, after the one
  // before it, and published before `closedAt` reads the owner's close as begun.
  const consume = (
    values: Stream.Stream<number>,
    owner: string,
    closedAt: () => number | undefined
  ): Effect.Effect<void> => {
    let last = 0;
    return Stream.runForEach(values, (value) =>
      Effect.sync(() => {
        const running = scheduler.running();
        if (running !== undefined) {
          failures.push(new Error(`${owner}'s consumer ran on job "${running}"'s stack`));
        }
        if (value <= last) {
          failures.push(new Error(`${owner}'s consumer saw ${value} after ${last}`));
        }
        const closed = closedAt();
        if (closed !== undefined && value > closed) {
          failures.push(new Error(`${owner}'s consumer saw ${value} after its close began`));
        }
        last = value;
      })
    );
  };
  // The host's subscription, running from the start: it sees every count published before stop.
  const hostConsumer = Effect.runSync(
    Effect.forkDetach(Stream.runCollect(runtime.subscribe(counts)), { startImmediately: true })
  );
  // The runtime's events, read from the start, each one off any job's stack.
  const events: Array<Frond.RuntimeEvent> = [];
  const eventsConsumer = Effect.runSync(
    Effect.forkDetach(
      Stream.runForEach(runtime.events, (event) =>
        Effect.sync(() => {
          const running = scheduler.running();
          if (running !== undefined) {
            failures.push(new Error(`the events consumer ran on job "${running}"'s stack`));
          }
          events.push(event);
        })
      ),
      { startImmediately: true }
    )
  );
  // Every acquire's consumer, each detached from the scope so its exit is its stream's end.
  const consumers: Array<Fiber.Fiber<void>> = [];
  // Half the seeds stop mid-run, and only in the second half of their steps, so the first half of
  // every run, and every step of the rest, interleaves on a running runtime.
  const stopsMidRun = seed % 2 === 0;
  let stopBegun = false;

  // Every scope an acquire opened, by the order it opened in, and how often each one closed.
  const closedCounts: Array<number> = [];
  const gates: Array<Deferred.Deferred<void>> = [];
  // Gates an interrupted body's cleanup waits on: a later step opens one, and `stop` opens all,
  // so a body releases across the steps that probe its instance while it does.
  const cleanupGates: Array<Deferred.Deferred<void>> = [];
  const openCleanups = (): void => {
    for (const gate of cleanupGates.splice(0)) {
      Deferred.doneUnsafe(gate, Exit.void);
    }
  };
  // How many of each instance's scopes are open, their finalizers not yet ended.
  const open: Array<number> = [];
  // The instance each scope belongs to, the dependency scopes its acquire read, and the dependent
  // scopes that read it, each by scope.
  const ownerOf: Array<number> = [];
  const readFrom: Array<ReadonlyArray<number>> = [];
  const readBy: Array<Array<number>> = [];
  // The count last published when each scope's close was first seen begun: its node's state
  // leaving the value, which the close's own job writes, or else its finalizer starting.
  const publishedAtClose: Array<number> = [];
  // How many acquires and bodies died, and each defect an acquire's finalizer died with.
  let acquiresDied = 0;
  let bodiesDied = 0;
  // Each defect an operation body's cleanup died with under an interrupt, so each reaches the
  // reporter once.
  const callDefects: Array<string> = [];
  // Those of a body that interrupted itself, which its callers are answered with: logged only when
  // every caller left before its settle, which the model does not track.
  const selfInterruptedDefects: Array<string> = [];
  let cleanups = 0;
  const finalizerDefects: Array<string> = [];
  const acquireOf = (
    instance: number,
    dependencies: ReadonlyArray<unknown>,
    values: Stream.Stream<number>
  ): Effect.Effect<A, string | Hushed, Scope.Scope> =>
    Effect.gen(function* () {
      if (stopBegun) {
        failures.push(new Error(`instance ${instance} acquired after stop began`));
      }
      const id = closedCounts.length;
      closedCounts.push(0);
      ownerOf[id] = instance;
      readBy[id] = [];
      const read = dependencies.filter((result): result is number => typeof result === "number");
      readFrom[id] = read;
      for (const dependency of read) {
        readBy[dependency]?.push(id);
      }
      if ((open[instance] ?? 0) > 0) {
        failures.push(new Error(`instance ${instance} acquired beside a scope still closing`));
      }
      open[instance] = (open[instance] ?? 0) + 1;
      // Some finalizers take turns, so a close spans the turns other jobs run in.
      const closeTurns = Math.floor(next() * 3);
      const finalizerDies = nextFinalizer() < 0.2;
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          publishedAtClose[id] ??= published;
          for (const dependent of readBy[id] ?? []) {
            if (closedCounts[dependent] === 0) {
              failures.push(
                new Error(`scope ${id} closed before its dependent scope ${dependent}`)
              );
            }
          }
          for (let turn = closeTurns; turn > 0; turn -= 1) {
            yield* Effect.yieldNow;
          }
          if ((bodies[instance] ?? 0) > 0) {
            failures.push(new Error(`instance ${instance} closed a scope a body still ran in`));
          }
          closedCounts[id] = (closedCounts[id] ?? 0) + 1;
          open[instance] = (open[instance] ?? 1) - 1;
          if (finalizerDies) {
            finalizerDefects.push(`acquire finalizer defect ${id}`);
            return yield* Effect.die(`acquire finalizer defect ${id}`);
          }
        })
      );
      consumers.push(
        yield* Effect.forkDetach(consume(values, `scope ${id}`, () => publishedAtClose[id]))
      );
      const outcome = next();
      if (outcome < 0.35) {
        return id;
      }
      if (outcome < 0.45) {
        return yield* nextHushed() < 0.3 ? Effect.fail(hushed) : Effect.fail("boom");
      }
      if (outcome < 0.5) {
        acquiresDied += 1;
        return yield* Effect.die("acquire defect");
      }
      if (outcome < 0.6) {
        return yield* Effect.interrupt;
      }
      if (outcome < 0.8) {
        const gate = Deferred.makeUnsafe<void>();
        gates.push(gate);
        yield* Deferred.await(gate);
        return id;
      }
      for (let turn = Math.floor(next() * 4); turn > 0; turn -= 1) {
        yield* Effect.yieldNow;
      }
      return id;
    });

  // How many bodies of each instance are running, from their start to the end of their cleanup.
  const bodies: Array<number> = [];
  // How many calls of each instance hold what their body added to its scope.
  const held: Array<number> = [];
  // For each scope, a gate its latest live run's consumer opens when it ends, however it ends.
  const liveDrained: Array<Deferred.Deferred<void>> = [];
  // The body every operation runs: it may end in each way a body can, and its interruption cleanup
  // may take turns, so an interrupt spans the jobs other intents run in.
  // A body's own instance is the one whose incarnation it runs on, so it holds the body's result.
  const selfHolds = (self: Frond.NodeBase<A>, result: A, body: string): void => {
    if (self.result !== result) {
      failures.push(new Error(`${body}'s ctx.self() is not its incarnation's instance`));
    }
  };
  const bodyOf = (
    instance: number,
    result: A,
    publish: Frond.Publish
  ): Effect.Effect<A, string | Muted, Scope.Scope> =>
    Effect.gen(function* () {
      const running = scheduler.running();
      if (running !== undefined) {
        failures.push(new Error(`instance ${instance} started a body on job "${running}"'s stack`));
      }
      if (stopBegun) {
        failures.push(new Error(`instance ${instance} started a body after stop began`));
      }
      if ((bodies[instance] ?? 0) > 0) {
        failures.push(new Error(`instance ${instance} ran two bodies at once`));
      }
      if (closedCounts[result] !== 0) {
        failures.push(new Error(`instance ${instance} ran a body on a closed incarnation`));
      }
      if ((held[instance] ?? 0) > 0) {
        failures.push(new Error(`instance ${instance} ran a body beside a settled call's scope`));
      }
      bodies[instance] = (bodies[instance] ?? 0) + 1;
      // What a body adds to its scope is released as its call settles, however the body ends.
      held[instance] = (held[instance] ?? 0) + 1;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          held[instance] = (held[instance] ?? 1) - 1;
        })
      );
      if (next() < 0.3) {
        publishNext(publish);
      }
      const cleanupTurns = Math.floor(next() * 3);
      // Some cleanups, interrupted by their incarnation's close, wait until the incarnation's live run
      // has finished consuming, which it does once the close ends its subscriptions: a close that
      // waits on the body before it ends them never ends.
      const waitsOnLive = nextAdded() < 0.2;
      // Some cleanups die once they ran, which no caller is answered with when the runtime
      // ordered the interrupt, so the scheduler's reporter must see it.
      const cleanupDies = nextCallCleanup() < 0.2;
      // Some cleanups hold until a later step, as one that waits on its server's reply does.
      const cleanupHolds = nextHeldCleanup() < 0.3;
      // A body that interrupts itself answers its callers with what its cleanup died with.
      let selfInterrupted = false;
      const work = Effect.gen(function* () {
        const outcome = next();
        if (outcome < 0.3) {
          return result;
        }
        if (outcome < 0.33) {
          return yield* Frond.Failure.classify(Effect.fail(muted), {
            Muted: { recovery: "none", report: "silent" },
          });
        }
        if (outcome < 0.37) {
          return yield* Effect.fail("body failed");
        }
        if (outcome < 0.4) {
          bodiesDied += 1;
          return yield* Effect.die("body defect");
        }
        if (outcome < 0.45) {
          selfInterrupted = true;
          return yield* Effect.interrupt;
        }
        if (outcome < 0.75) {
          const gate = Deferred.makeUnsafe<void>();
          gates.push(gate);
          yield* Deferred.await(gate);
          return result;
        }
        for (let turn = Math.floor(next() * 4); turn > 0; turn -= 1) {
          yield* Effect.yieldNow;
        }
        return result;
      });
      return yield* Effect.ensuring(
        Effect.onInterrupt(work, () =>
          Effect.gen(function* () {
            for (let turn = cleanupTurns; turn > 0; turn -= 1) {
              yield* Effect.yieldNow;
            }
            // A body that interrupted itself does not hold, so few callers leave before its settle;
            // its cleanup's defect is logged when every caller did.
            if (cleanupHolds && !selfInterrupted && !stopBegun) {
              const gate = Deferred.makeUnsafe<void>();
              cleanupGates.push(gate);
              yield* Deferred.await(gate);
            }
            const drained = liveDrained[result];
            if (waitsOnLive && drained !== undefined && publishedAtClose[result] !== undefined) {
              yield* Deferred.await(drained);
            }
            if (cleanupDies) {
              cleanups += 1;
              bodiesDied += 1;
              (selfInterrupted ? selfInterruptedDefects : callDefects).push(
                `call cleanup defect ${cleanups}`
              );
              return yield* Effect.die(`call cleanup defect ${cleanups}`);
            }
          })
        ),
        Effect.sync(() => {
          bodies[instance] = (bodies[instance] ?? 1) - 1;
        })
      );
    });

  // A word an operation body says through its own validity.
  type Word = "invalidate" | "confirm";
  // The last word each page operation's body said before it staged its token, by that token.
  const wordOf = new Map<number, Word>();
  // Per instance, how many marks could explain a move of its value to Stale: the model's own
  // invalidates, and the landings of tokens whose body's last word was `invalidate`.
  const marksOf: Array<number> = [];
  // The body of an operation that takes a page: it answers the page it ran with, which must be a
  // frozen copy its caller's later write cannot reach. Its whole run is one journal stage: it first
  // writes a token of its own into it, which dies as it is written or as it replays while the
  // instance is locked, then says its words into it, so the token and the last word land together
  // once the body succeeded.
  const pageBodyOf = (
    instance: number,
    result: A,
    input: Page,
    publish: Frond.Publish,
    words: ReadonlyArray<Word> = []
  ): Effect.Effect<number, string | Muted, Scope.Scope | Frond.Journal.Journal> =>
    Effect.suspend(() => {
      // Some bodies put a finalizer around their stage, never inside it, since a stage opened
      // under a stage that has ended is refused. One in the call's scope, around the whole body,
      // opens a root stage of its own, which lands whenever the call still runs, so its token goes
      // to a box no check reads, and a death of its own would be a body's defect the model did not
      // make. One in a scope of its own around a stage nested in the body's runs as that scope
      // closes, and opens its stage into the body's, still open, so it writes the body's token into
      // the box the checks read: it lands only as the body's stage lands, once the body succeeded.
      const finalizer =
        nextSectionFinalizer() < 0.2 ? (nextNestedFinalizer() < 0.5 ? "nested" : "call") : "none";
      let token = 0;
      return Effect.andThen(
        finalizer === "call"
          ? Effect.addFinalizer(() =>
              Frond.Journal.stage((closing) =>
                Frond.Journal.update(closing, (_read, write) => {
                  write(finalizerTokens[instance] as Box<number>, token);
                })
              )
            )
          : Effect.void,
        pageStageOf(instance, result, input, publish, words, finalizer === "nested", (made) => {
          token = made;
        })
      );
    });

  const pageStageOf = (
    instance: number,
    result: A,
    input: Page,
    publish: Frond.Publish,
    words: ReadonlyArray<Word>,
    nested: boolean,
    made: (token: number) => void
  ): Effect.Effect<number, string | Muted, Scope.Scope | Frond.Journal.Journal> =>
    Frond.Journal.stage((stage) =>
      Effect.gen(function* () {
        if (input.page === writtenLater || !Object.isFrozen(input)) {
          failures.push(
            new Error(`instance ${instance} ran a body on input its caller still owns`)
          );
        }
        tokens += 1;
        const token = tokens;
        made(token);
        const said = words.at(-1);
        if (said !== undefined) {
          wordOf.set(token, said);
        }
        yield* Frond.Journal.update(stage, (read, write) => {
          write(stagedTokens[instance] as Box<number>, token);
          if (read(locks[instance] as Box<boolean>)) {
            bodiesDied += 1;
            throw "body defect";
          }
        });
        for (const word of words) {
          yield* Frond.Journal[word];
        }
        if (nested) {
          yield* Effect.scoped(
            Effect.andThen(
              Effect.addFinalizer(() =>
                Frond.Journal.stage((closing) =>
                  Frond.Journal.update(closing, (_read, write) => {
                    write(stagedTokens[instance] as Box<number>, token);
                  })
                )
              ),
              Frond.Journal.stage(() => Effect.void)
            )
          );
        }
        yield* bodyOf(instance, result, publish);
        succeededTokens.add(token);
        return input.page;
      })
    );

  // The body of the optimistic operation: one optimistic stage that shows a token of its own while
  // it runs, then answers
  // its page. The token joins `runningShown` while the body runs and `failedShown` once it ends
  // without succeeding. Some bodies fork the stage into a scope that outlives the call instead, so
  // it never closes: its token joins `outlivedShown` once the body ends, and must stop showing once
  // the call has ended.
  const shownBodyOf = (
    instance: number,
    result: A,
    input: Page,
    publish: Frond.Publish
  ): Effect.Effect<number, string | Muted, Scope.Scope | Frond.Journal.Journal> =>
    Effect.suspend(() => {
      tokens += 1;
      const token = tokens;
      runningShown.add(token);
      const show = (stage: Frond.Journal.Stage) =>
        Frond.Journal.update(stage, (_read, write) => {
          write(shownTokens[instance] as Box<number>, token);
        });
      if (nextOutlive() < 0.2) {
        return Effect.gen(function* () {
          const shown = Deferred.makeUnsafe<void>();
          yield* Effect.forkIn(
            Frond.Journal.stage(
              (stage) =>
                Effect.gen(function* () {
                  yield* show(stage);
                  yield* Deferred.succeed(shown, undefined);
                  return yield* Effect.never;
                }),
              { optimistic: true }
            ),
            outliving
          );
          yield* Deferred.await(shown);
          yield* bodyOf(instance, result, publish);
          return input.page;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              runningShown.delete(token);
              outlivedShown.add(token);
            })
          )
        );
      }
      return Frond.Journal.stage(
        (stage) =>
          Effect.gen(function* () {
            yield* show(stage);
            yield* bodyOf(instance, result, publish);
            succeededTokens.add(token);
            return input.page;
          }),
        { optimistic: true }
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            runningShown.delete(token);
            if (!succeededTokens.has(token)) {
              failedShown.add(token);
            }
          })
        )
      );
    });

  // The page of the refresh body that last succeeded on each instance.
  const succeededPage: Array<number> = [];
  // A box per instance that each refresh body writes its page to with `ctx.update` before it runs
  // on: it may only ever show the page of a body that succeeded.
  const writtenPages: Array<Box<number>> = [];
  // A box per instance that, while true, makes a refresh body's write die, when written or when
  // it replays as its refresh lands.
  const locks: Array<Box<boolean>> = [];
  // A box per instance that each page operation's body stages a token of its own to: it may only
  // ever show the token of a body that succeeded, never one still running or one that failed.
  const stagedTokens: Array<Box<number>> = [];
  const succeededTokens = new Set<number>([0]);
  // A box per instance the optimistic operation's body shows its token in while it runs.
  const shownTokens: Array<Box<number>> = [];
  const runningShown = new Set<number>();
  const failedShown = new Set<number>();
  // Tokens of stages forked into `outliving` whose body has ended.
  const outlivedShown = new Set<number>();
  const outliving = Effect.runSync(Scope.make());
  // A box per instance a page body's section finalizer writes its token to.
  const finalizerTokens: Array<Box<number>> = [];
  let tokens = 0;
  for (let instance = 0; instance < classCount * shardCount; instance += 1) {
    writtenPages.push(Box.make(realm, 0));
    locks.push(Box.make(realm, false));
    stagedTokens.push(Box.make(realm, 0));
    shownTokens.push(Box.make(realm, 0));
    finalizerTokens.push(Box.make(realm, 0));
    marksOf.push(0);
  }

  // Each defect a live run died with, its cleanup died with under an interrupt, or its finalizer
  // died with, so each reaches the reporter once.
  // The finalizer may take turns, so a stop, an evict, or a restart can land while it runs.
  const liveDefects: Array<string> = [];
  let liveRuns = 0;
  // The count last published when each live run's finalizer started, after its run ended.
  const publishedAtLiveClose: Array<number> = [];
  const liveOf = (
    scope: number,
    values: Stream.Stream<number>
  ): Effect.Effect<void, never, Scope.Scope> =>
    Effect.gen(function* () {
      const run = liveRuns;
      liveRuns += 1;
      const drained = Deferred.makeUnsafe<void>();
      liveDrained[scope] = drained;
      yield* Effect.forkScoped(
        Effect.ensuring(
          consume(values, `live run ${run}`, () => publishedAtLiveClose[run]),
          Effect.sync(() => {
            Deferred.doneUnsafe(drained, Exit.void);
          })
        )
      );
      const closeTurns = Math.floor(next() * 3);
      const finalizerDies = next() < 0.5;
      // A run that dies before its consumer starts closes its scope, which interrupts the consumer
      // before its `ensuring` is in place, so the run's own close opens the gate too.
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          Deferred.doneUnsafe(drained, Exit.void);
          publishedAtLiveClose[run] ??= published;
          for (let turn = closeTurns; turn > 0; turn -= 1) {
            yield* Effect.yieldNow;
          }
          if (finalizerDies) {
            liveDefects.push(`live finalizer defect ${run}`);
            return yield* Effect.die(`live finalizer defect ${run}`);
          }
        })
      );
      const outcome = next();
      if (outcome < 0.4) {
        liveDefects.push(`live defect ${run}`);
        return yield* Effect.die(`live defect ${run}`);
      } else if (outcome < 0.7) {
        // Some runs that wait clean up with a defect once a refresh, an evict or the stop
        // interrupts them; the defect is noted when the cleanup runs, so it counts only then.
        const cleanupDies = nextLiveCleanup() < 0.5;
        return yield* cleanupDies
          ? Effect.ensuring(
              Effect.never,
              Effect.suspend(() => {
                liveDefects.push(`live cleanup defect ${run}`);
                return Effect.die(`live cleanup defect ${run}`);
              })
            )
          : Effect.never;
      }
    });

  const admissions: ReadonlyArray<Frond.Admission> = ["queue", "reject", "join", "latest"];
  // The issue number of each `ordered` call whose body ran, by instance, in the order they ran,
  // and the last number issued: requests are served in the order they were issued.
  const ranOrdered: Array<ReadonlyArray<number>> = [];
  let orderedIssued = 0;
  type AnyKeyed = Frond.KeyedDependency<
    Frond.NodeClass<unknown, unknown, unknown, unknown, Page, unknown>
  >;
  // Every class by index, as a dependency names it, the earlier classes each one depends on, and
  // the shard offset from its own key at which it reads each of them.
  const declared: Array<Frond.NodeClass<unknown, unknown, unknown, Shard, Page, unknown>> = [];
  const dependsOn: Array<ReadonlyArray<readonly [number, number]>> = [];
  for (let index = 0; index < classCount; index += 1) {
    dependsOn.push(
      Array.from({ length: index }, (_, earlier) => earlier)
        .filter(() => next() < 0.5)
        .map((earlier) => [earlier, Math.floor(next() * shardCount)] as const)
    );
  }
  /** The instance one class is at one shard, as the tracking arrays index it. */
  const instanceOf = (index: number, key: Shard): number => index * shardCount + key.shard;
  // Whether each class is replaced by its fake.
  const replaced: Array<boolean> = [];
  // A class, or the fake that replaces it: the same shape without dependencies, as a class of its own.
  const nodeOf = (index: number, fake = false) =>
    class extends Frond.Node(
      {
        name: `Node${index}`,
        // Marked stale by the model's own stream, so a read sometimes starts a refresh.
        resultValidity: { policy: "manual" },
        key: Frond.Key.structure<Shard>(),
        result: Frond.Result.type<number>(),
        params: Frond.Params((): Page => ({ page: 0 })),
        // A fake declares no dependencies.
        ...(fake
          ? {}
          : {
              dependencies: Frond.Dependencies((key: Shard): Readonly<Record<string, AnyKeyed>> => {
                const entries: Array<[string, AnyKeyed]> = [];
                for (const [earlier, offset] of dependsOn[index] ?? []) {
                  const node = declared[earlier];
                  if (node !== undefined) {
                    const shard = (key.shard + offset) % shardCount;
                    entries.push([`node${earlier}`, Frond.Dependency.on(node, { shard })]);
                  }
                }
                return Object.fromEntries(entries);
              }),
            }),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            if ((replaced[index] ?? false) !== fake) {
              failures.push(new Error(`class ${index} ran the ${fake ? "fake" : "real"} acquire`));
            }
            return yield* acquireOf(
              instanceOf(index, ctx.key),
              // A fake is handed the record that refuses to be listed.
              fake ? [] : Object.values(ctx.dependencies).map((view) => view.result),
              ctx.subscribe(counts)
            );
          },
          { timeout: "unbounded" }
        ),
        operations: {
          queue: Frond.Operation(
            function* (ctx) {
              selfHolds(ctx.self(), ctx.result, "an operation");
              const body = bodyOf(instanceOf(index, ctx.key), ctx.result, ctx.publish);
              const confirm = nextCurrent();
              // A confirm said in a stage lands with it, once the body succeeded; one said with no
              // stage, after the body, applies as it is said.
              if (confirm < 0.15) {
                return yield* Frond.Journal.stage(() =>
                  Effect.andThen(Frond.Journal.confirm, body)
                );
              }
              const answer = yield* body;
              if (confirm < 0.3) {
                yield* Frond.Journal.confirm;
              }
              return answer;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
          reject: Frond.Operation(
            function* (ctx) {
              return yield* bodyOf(instanceOf(index, ctx.key), ctx.result, ctx.publish);
            },
            { timeout: "unbounded", admission: "reject" }
          ),
          join: Frond.Operation(
            function* (ctx) {
              return yield* bodyOf(instanceOf(index, ctx.key), ctx.result, ctx.publish);
            },
            { timeout: "unbounded", admission: "join" }
          ),
          latest: Frond.Operation(
            function* (ctx) {
              return yield* bodyOf(instanceOf(index, ctx.key), ctx.result, ctx.publish);
            },
            { timeout: "unbounded", admission: "latest" }
          ),
          joinPage: Frond.Operation(
            function* (ctx, input: Page) {
              return yield* pageBodyOf(instanceOf(index, ctx.key), ctx.result, input, ctx.publish);
            },
            { timeout: "unbounded", admission: "join" }
          ),
          latestPage: Frond.Operation(
            function* (ctx, input: Page) {
              // A superseded or deserted call that marked the value current must not make it so.
              const confirmed = nextCurrent() < 0.3;
              // Nor may one that marked it stale, or said both: only a call whose stage lands marks
              // the value, with the stage's last word, in the update that lands its token.
              const choice = nextWord();
              const words: ReadonlyArray<Word> =
                choice < 0.15
                  ? ["invalidate"]
                  : choice < 0.25
                    ? ["invalidate", "confirm"]
                    : choice < 0.35
                      ? ["confirm", "invalidate"]
                      : [];
              return yield* pageBodyOf(
                instanceOf(index, ctx.key),
                ctx.result,
                input,
                ctx.publish,
                confirmed ? ["confirm", ...words] : words
              );
            },
            { timeout: "unbounded", admission: "latest" }
          ),
          optimistic: Frond.Operation(
            function* (ctx, input: Page) {
              return yield* shownBodyOf(instanceOf(index, ctx.key), ctx.result, input, ctx.publish);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
          // Notes the number its caller was issued under and ends at once, so the numbers each
          // instance notes show the order its queued calls ran in.
          ordered: Frond.Operation(
            function* (ctx, input: { readonly issued: number; readonly before?: number }) {
              const instance = instanceOf(index, ctx.key);
              ranOrdered[instance] = [...(ranOrdered[instance] ?? []), input.issued];
              if (input.before !== undefined && ctx.params.page === input.before) {
                failures.push(
                  new Error(`instance ${instance} ran a call with the params of a later refresh`)
                );
              }
              return yield* Effect.succeed(input.issued);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
          joinTicket: Frond.Operation(
            function* (ctx, input: Ticket) {
              if (!tickets.includes(input)) {
                failures.push(
                  new Error("a body ran with a copy of an input that is not plain data")
                );
              }
              return yield* pageBodyOf(
                instanceOf(index, ctx.key),
                ctx.result,
                Object.freeze({ page: input.page }),
                ctx.publish
              );
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
        refresh: Frond.Refresh(
          function* (ctx) {
            const instance = instanceOf(index, ctx.key);
            selfHolds(ctx.self(), ctx.result, "a refresh");
            if (ctx.params.page === writtenLater) {
              failures.push(
                new Error(`instance ${instance} refreshed with params written after its call`)
              );
            }
            const page = ctx.params.page;
            // A write that dies as it is written ends the body in that defect; one that dies as it
            // replays ends the refresh in it after the body succeeded. Either ends the call so.
            ctx.update((read, write) => {
              write(writtenPages[instance] as Box<number>, page);
              if (read(locks[instance] as Box<boolean>)) {
                bodiesDied += 1;
                throw "body defect";
              }
            });
            yield* bodyOf(instance, ctx.result, ctx.publish);
            succeededPage[instance] = page;
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          selfHolds(ctx.self(), ctx.result, "a live body");
          yield* liveOf(ctx.result, ctx.subscribe(counts));
        }),
      }
    ) {};
  type Node = ReturnType<typeof nodeOf>;
  type Handle =
    Node extends Frond.NodeClass<A, infer E, infer Ops, infer K, infer P, infer R, infer V>
      ? ReturnType<typeof runtime.handle<A, E, Ops, K, P, R, V, InstanceType<Node>>>
      : never;
  const nodes: Array<Node> = [];
  for (let index = 0; index < classCount; index += 1) {
    const node = nodeOf(index);
    nodes.push(node);
    declared.push(node);
  }
  if (seed % 3 === 1) {
    for (let index = 0; index < classCount; index += 1) {
      if (next() < 0.5) {
        const node = nodes[index] as Node;
        replaced[index] = true;
        // The runtime makes nothing under a replaced class.
        dependsOn[index] = [];
        const { definition } = Testing.replace(node, nodeOf(index, true))[replacementKey];
        replacements.set(node, definition);
      }
    }
  }
  let throwing = false;
  const stops: Array<() => void> = [];
  // The handle each instance gave the last time it was taken, and every handle it ever gave: the
  // model holds each one, so its key must answer the same handle every time, across rests.
  const handles = new Map<number, Handle>();
  const given = new Map<number, Array<Handle>>();
  // Takes an instance's handle, as a consumer does, at any point in the run, under a fresh key
  // object spelled one of the ways that name the same key: the first time, its state gets a
  // watcher that throws while `throwing` is on.
  const handleOf = (index: number, shard: number): Handle => {
    const node = nodes[index] as Node;
    const spelling = next();
    const key: Shard =
      spelling < 0.4
        ? { shard }
        : spelling < 0.7
          ? { note: undefined, shard }
          : { shard, note: undefined };
    const handle = runtime.handle(node, key);
    const instance = instanceOf(index, key);
    const last = handles.get(instance);
    const first = given.get(instance)?.[0];
    if (first !== undefined && first !== handle) {
      failures.push(
        new Error(`instance ${instance}'s key answered a new handle while one is held`)
      );
    }
    handles.set(instance, handle);
    if (last !== undefined && (given.get(instance) ?? []).includes(handle)) {
      return handle;
    }
    given.set(instance, [...(given.get(instance) ?? []), handle]);
    // Names each dependency this node is committed `Ready` over that is not `Ready` with the result
    // it read. The selector reads this node's state first, so it tracks it from the start, and each
    // dependency's once its handle is taken; `stop` disposes each instance on its own.
    stops.push(
      Realm.watch(
        realm,
        (read) => {
          const state = read(handle.state);
          if (stopBegun || state._tag !== "Ready") {
            return "";
          }
          const violations: Array<string> = [];
          for (const dependency of readFrom[state.value.result] ?? []) {
            const ownerHandle = handles.get(ownerOf[dependency] ?? -1);
            if (ownerHandle === undefined) {
              continue;
            }
            const ownerState = read(ownerHandle.state);
            // A key with no instance reads Idle, which says nothing about a dependent's value.
            if (ownerState._tag === "Idle") {
              continue;
            }
            if (ownerState._tag !== "Ready" || ownerState.value.result !== dependency) {
              violations.push(`scope ${state.value.result} Ready over scope ${dependency}`);
            }
          }
          return violations.join("; ");
        },
        (violations) => {
          if (violations !== "") {
            failures.push(new Error(violations));
          }
        }
      )
    );
    // Names a params change on a node with a value that is not the page of the refresh body that
    // last succeeded on it. A refresh of a node with no incarnation sets its params at once.
    let page = 0;
    let lastTag = "Idle";
    stops.push(
      Realm.watch(
        realm,
        (read) => `${read(handle.params).page}:${read(handle.state)._tag}`,
        (seen) => {
          const [now, tag] = seen.split(":");
          const changed = Number(now);
          if (changed === writtenLater) {
            failures.push(new Error(`instance ${instance} took params written after its call`));
          }
          // A rest takes the key back to its first params, page 0, with no refresh. A handle that
          // reads Idle once its instance comes to rest meets the key's next incarnation as it
          // stands when it is acquired, so a change out of Idle says nothing.
          if (
            changed !== page &&
            changed !== 0 &&
            tag === "Ready" &&
            lastTag !== "Idle" &&
            !stopBegun &&
            handles.get(instance) === handle
          ) {
            if (succeededPage[instance] !== changed) {
              failures.push(
                new Error(
                  `instance ${instance} took page ${changed} from no refresh that succeeded`
                )
              );
            }
          }
          page = changed;
          lastTag = tag ?? "";
        }
      )
    );
    // Names a page a refresh body wrote that shows, though no body that wrote it succeeded.
    stops.push(
      Realm.watch(
        realm,
        (read) => read(writtenPages[instance] as Box<number>),
        (written) => {
          if (!stopBegun && succeededPage[instance] !== written) {
            failures.push(
              new Error(`instance ${instance} shows page ${written} from no refresh that succeeded`)
            );
          }
        }
      )
    );
    // Names a token a page operation's body staged that shows, though the body that staged it did
    // not succeed.
    stops.push(
      Realm.watch(
        realm,
        (read) => read(stagedTokens[instance] as Box<number>),
        (token) => {
          if (!stopBegun && !succeededTokens.has(token)) {
            failures.push(
              new Error(
                `instance ${instance} shows token ${token} from no operation that succeeded`
              )
            );
          }
        }
      )
    );
    // Names a landed token whose body's last word was `invalidate` while the value reads Current
    // in the update that landed it, and a move to Stale that neither the model's own invalidates
    // nor such a landing explains, as a call that did not land marking the value would be.
    let landedToken = 0;
    let lastValidity = "Current";
    let moves = 0;
    stops.push(
      Realm.watch(
        realm,
        (read) =>
          `${read(stagedTokens[instance] as Box<number>)} ${read(handle.validity.state)._tag}`,
        (seen) => {
          const [shown, validity] = seen.split(" ");
          const token = Number(shown);
          if (token !== landedToken && wordOf.get(token) === "invalidate") {
            marksOf[instance] = (marksOf[instance] ?? 0) + 1;
            if (!stopBegun && validity !== "Stale") {
              failures.push(
                new Error(`instance ${instance} landed token ${token} without its invalidate`)
              );
            }
          }
          if (validity === "Stale" && lastValidity !== "Stale") {
            moves += 1;
            if (!stopBegun && moves > (marksOf[instance] ?? 0)) {
              failures.push(
                new Error(`instance ${instance} went stale by a mark of no call that landed`)
              );
            }
          }
          landedToken = token;
          lastValidity = validity ?? "";
        }
      )
    );
    // Names a token the optimistic operation's body showed that still shows once that body ended
    // without succeeding, or that shows while no body of its own ever ran.
    stops.push(
      Realm.watch(
        realm,
        (read) => read(shownTokens[instance] as Box<number>),
        (token) => {
          if (
            failedShown.has(token) ||
            (!succeededTokens.has(token) && !runningShown.has(token) && !outlivedShown.has(token))
          ) {
            failures.push(
              new Error(`instance ${instance} shows token ${token} of a body that did not succeed`)
            );
          }
        }
      )
    );
    // Marks the close of each value this node held as begun once its state leaves that value.
    let held: number | undefined;
    stops.push(
      Realm.watch(
        realm,
        (read) => {
          const state = read(handle.state);
          return state._tag === "Ready" ? state.value.result : undefined;
        },
        (value) => {
          if (held !== undefined && value !== held) {
            publishedAtClose[held] ??= published;
          }
          held = value;
        }
      )
    );
    stops.push(
      Realm.watch(
        realm,
        (read) => read(handle.state)._tag,
        () => {
          if (throwing) {
            throw new Error("watch defect");
          }
        }
      )
    );
    return handle;
  };

  const readers: Array<Reader> = [];
  const callers: Array<Reader> = [];
  // A folder keyed by shard whose parent is the folder at the next shard, so its keys name each
  // other through data alone: every read of one must be refused as a cycle before any body runs.
  type LoopKey = Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown, unknown>>;
  class Loop extends Frond.Node(
    {
      name: "Loop",
      key: Frond.Key.structure<Shard>(),
      result: Frond.Result.type<number>(),
      dependencies: Frond.Dependencies(
        (key): Readonly<Record<string, LoopKey>> => ({
          parent: Frond.Dependency.on(Loop, { shard: (key.shard + 1) % shardCount }),
        })
      ),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          failures.push(new Error("a folder on a cycle ran its acquire"));
          return yield* Effect.succeed(0);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  // Every read of a folder on the cycle, and whether it began after `stop`.
  const loops: Array<{
    readonly afterStop: boolean;
    readonly fiber: Fiber.Fiber<unknown, unknown>;
  }> = [];
  // Every workflow's caller, and how many workflow programs are running.
  const workflowCallers: Array<WorkflowCaller> = [];
  let programs = 0;
  // Records a continuation that resumed on a job's stack, whatever the effect answered.
  const offTheStack = <X>(effect: Effect.Effect<X, ReadError>, who: string) =>
    Effect.onExit(effect, () =>
      Effect.sync(() => {
        const running = scheduler.running();
        if (running !== undefined) {
          failures.push(new Error(`a ${who} resumed on job "${running}"'s stack`));
        }
      })
    );
  const later: Array<Fiber.Fiber<unknown, unknown>> = [];
  const retries: Array<Fiber.Fiber<void>> = [];
  const turn = (): Promise<void> => Effect.runPromise(Effect.yieldNow);

  // What `runtime.inspect` gets wrong now: an entry out of order or named twice, an instance taken
  // by a handle with no entry or one that disagrees with its handle, an entry no handle or declared
  // dependency made, or a dependency its key does not declare. It reads no seeded choice.
  // Every instance an inspection has listed in the run.
  const madeFor = new Set<number>();
  // The node class instance each instance last showed Ready, with the result it held: one result
  // is one incarnation, which constructs its class once, so it shows one instance.
  const shownNode = new Map<number, { readonly result: unknown; readonly node: object }>();
  // The revision and landing each instance last read, to check the revision only moves on.
  const shownRevision = new Map<
    number,
    { readonly revision: number; readonly landedAt: number | undefined }
  >();
  const inspectionFaults = (): ReadonlyArray<string> => {
    const faults: Array<string> = [];
    const inspected = runtime.inspect();
    const at = new Map<number, Frond.Inspected>();
    // A key has one instance, so no two entries name the same one.
    // A folder on the cycle is no model class: its reads are checked once the run ends.
    inspected
      .filter((entry) => entry.node !== "Loop")
      .forEach((entry) => {
        const instance = instanceOf(Number(entry.node.slice("Node".length)), entry.key as Shard);
        if (at.has(instance)) {
          faults.push(`two entries name instance ${instance}`);
        }
        at.set(instance, entry);
        madeFor.add(instance);
      });
    for (const [instance, handle] of handles) {
      const entry = at.get(instance);
      const { state, params, aimedParams, refreshState, busy, landedAt, revision, validity } =
        Realm.untracked(realm, (read) => ({
          state: read(handle.state),
          params: read(handle.params),
          aimedParams: read(handle.aimedParams),
          refreshState: read(handle.refreshState),
          busy: read(handle.busy),
          landedAt: read(handle.landedAt),
          revision: read(handle.revision),
          validity: read(handle.validity.state),
        }));
      // With no refresh in flight, a refresh aims at the params that landed.
      if (
        refreshState._tag !== "Running" &&
        JSON.stringify(aimedParams) !== JSON.stringify(params)
      ) {
        faults.push(`instance ${instance} aims at other params with no refresh in flight`);
      }
      // The revision never goes back, and a new landing moves it on; the inspection reads it too.
      const lastRevision = shownRevision.get(instance);
      if (lastRevision !== undefined) {
        if (revision < lastRevision.revision) {
          faults.push(`instance ${instance} revision went back to ${revision}`);
        }
        if (
          landedAt !== undefined &&
          landedAt !== lastRevision.landedAt &&
          revision <= lastRevision.revision
        ) {
          faults.push(`instance ${instance} landed at ${landedAt} and kept revision ${revision}`);
        }
      }
      shownRevision.set(instance, { revision, landedAt });
      if (entry !== undefined && entry.revision !== revision) {
        faults.push(`instance ${instance} inspects revision ${entry.revision}, reads ${revision}`);
      }
      // Only a value can be stale.
      if (validity._tag === "Stale" && state._tag !== "Ready") {
        faults.push(`instance ${instance} is ${state._tag} and reads Stale`);
      }
      // A stage forked past its call drops once the call has ended, so with no call running the
      // instance shows no token of such a stage.
      const shownToken = Source.peek(shownTokens[instance] as Box<number>);
      if (entry?.call === undefined && outlivedShown.has(shownToken)) {
        faults.push(`instance ${instance} shows token ${shownToken} of a stage its call outlived`);
      }
      // Busy while an attempt or a call runs; never on a failed node, or a Ready one whose lane
      // runs nothing, which holds no queued call. A value is stamped with when it landed.
      const running = state._tag === "Pending" || entry?.call !== undefined;
      const resting = state._tag !== "Idle" && !running;
      if ((running && !busy) || (resting && busy)) {
        faults.push(`instance ${instance} is ${state._tag} and reads busy ${busy}`);
      }
      // A call body runs until its cleanup ends, an evicted one too, and busy holds that long.
      if ((bodies[instance] ?? 0) > 0 && !busy) {
        faults.push(`instance ${instance} runs a body and reads busy false`);
      }
      if ((state._tag === "Ready") !== (landedAt !== undefined)) {
        faults.push(`instance ${instance} is ${state._tag} and reads landedAt ${landedAt}`);
      }
      if (state._tag === "Ready") {
        const node: unknown = state.value;
        if (!(node instanceof Frond.NodeBase)) {
          faults.push(`instance ${instance} is Ready with no node class instance`);
        } else {
          const hasDependenciesField = !replaced[Math.floor(instance / shardCount)];
          if (Object.prototype.hasOwnProperty.call(node, "dependencies") !== hasDependenciesField) {
            faults.push(`instance ${instance} lists the wrong dependency fields`);
          }
          const shown = shownNode.get(instance);
          if (shown !== undefined && shown.result === node.result && shown.node !== node) {
            faults.push(`instance ${instance} constructed its class twice for one result`);
          }
          shownNode.set(instance, { result: node.result, node });
        }
      }
      const held =
        state._tag === "Ready"
          ? // The handle holds the node instance; an inspection reads the result it holds.
            (state.value as { readonly result: unknown }).result
          : state._tag === "Failed"
            ? state.failure
            : state._tag === "Defect"
              ? state.defect
              : undefined;
      const inspectedHeld =
        entry?.state === "Ready"
          ? entry.value
          : entry?.state === "Failed"
            ? entry.failure
            : entry?.state === "Defect"
              ? entry.defect
              : undefined;
      // A key whose instance is at rest, or not read yet, has no entry: its handle reads the
      // empty state and its key's first params, and making none.
      if (entry === undefined) {
        if (
          state._tag !== "Idle" ||
          busy ||
          landedAt !== undefined ||
          refreshState._tag !== "Settled" ||
          params.page !== 0
        ) {
          faults.push(`instance ${instance} has no entry and reads ${state._tag}`);
        }
      } else if (
        entry.state !== state._tag ||
        !Object.is(inspectedHeld, held) ||
        // An Idle handle not bound yet reads its key's first params as a copy of its own.
        !(
          Object.is(entry.params, params) ||
          (state._tag === "Idle" && JSON.stringify(entry.params) === JSON.stringify(params))
        ) ||
        !Object.is(entry.refreshState, refreshState)
      ) {
        faults.push(`instance ${instance} inspected apart from its handle`);
      }
    }
    for (const [instance, entry] of at) {
      const index = Math.floor(instance / shardCount);
      const shard = instance % shardCount;
      const declares = (dependency: number): boolean =>
        (dependsOn[index] ?? []).some(
          ([earlier, offset]) =>
            dependency === instanceOf(earlier, { shard: (shard + offset) % shardCount })
        );
      for (const address of entry.dependencies) {
        const dependency = inspected.find(
          (each) => each.node === address.node && each.keyText === address.keyText
        );
        if (
          dependency === undefined ||
          !declares(
            instanceOf(Number(dependency.node.slice("Node".length)), dependency.key as Shard)
          )
        ) {
          faults.push(
            `instance ${instance} linked to ${address.node} ${address.keyText}, which it does not declare`
          );
        }
      }
      // Made by its handle, or by the acquire of a dependent made at some point in the run, which
      // may since have come to rest.
      const made =
        handles.has(instance) ||
        [...madeFor].some((dependent) => {
          const dependentIndex = Math.floor(dependent / shardCount);
          return (dependsOn[dependentIndex] ?? []).some(
            ([earlier, offset]) =>
              instance ===
              instanceOf(earlier, { shard: ((dependent % shardCount) + offset) % shardCount })
          );
        });
      if (!made) {
        faults.push(`instance ${instance} inspected with no handle and no dependent`);
      }
    }
    return faults;
  };

  // The instance a workflow run acts on, and how its program ends after its steps.
  type WorkflowInput = {
    readonly index: number;
    readonly shard: number;
    readonly ending: WorkflowEnding;
  };
  let lastInput: WorkflowInput | undefined;
  // One definition declares a schema that refuses an instance index below zero, which no run
  // of the model's own names.
  const WorkflowInputSchema = Schema.Struct({
    index: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
    shard: Schema.Number,
    ending: Schema.Literals(["returns", "fails", "interrupts", "dies"]),
  });
  const workflowNamed = (name: string, schema?: typeof WorkflowInputSchema) =>
    Frond.Workflow.define({
      name,
      ...(schema === undefined ? {} : { input: schema }),
      program: (current, input: WorkflowInput) =>
        Effect.gen(function* () {
          if (input.index < 0) {
            failures.push(new Error(`workflow ${name} started its program on a refused input`));
          }
          if (stopBegun) {
            failures.push(new Error(`workflow ${name} started its program after stop began`));
          }
          if (programs > 0) {
            failures.push(new Error(`workflow ${name} ran beside another program`));
          }
          programs += 1;
          const target = current.handle(nodes[input.index] as Node, { shard: input.shard });
          yield* Effect.ensuring(
            Effect.gen(function* () {
              const called = yield* Effect.exit(target.operations.queue());
              yield* target.evict;
              switch (input.ending) {
                case "fails":
                  return yield* Effect.fail({
                    _tag: "Failed" as const,
                    failure: "workflow failed",
                  });
                case "interrupts":
                  return yield* Effect.interrupt;
                case "dies":
                  return yield* Effect.orDie(called);
                case "returns":
                  return undefined;
              }
            }),
            Effect.sync(() => {
              programs -= 1;
            })
          );
        }),
      // Handed the run's own input, which names a run that fails or dies; one that dies does so
      // only when its call failed, so it may also succeed.
      recover: (cause, _runtime, input) =>
        Effect.sync(() => {
          const failing = input.ending === "fails" || input.ending === "dies";
          if (stopBegun || programs > 0 || Cause.hasInterruptsOnly(cause) || !failing) {
            failures.push(new Error(`workflow ${name} recovered when it must not`));
          }
        }),
    });
  const SignOut = workflowNamed("SignOut", WorkflowInputSchema);
  const Switch = workflowNamed("Switch");
  for (let stepIndex = 0; stepIndex < stepCount; stepIndex += 1) {
    const choice = next();
    const index = Math.floor(next() * classCount);
    const shard = Math.floor(next() * shardCount);
    const instance = handleOf(index, shard);
    // Some reads go through a handle the key gave before its instance came to rest, which must
    // reach the key's instance all the same.
    const earlier = given.get(index * shardCount + shard) ?? [];
    const reading =
      nextEarlier() < 0.2
        ? (earlier[Math.floor(nextEarlier() * earlier.length)] ?? instance)
        : instance;
    if (next() < 0.2) {
      publishNext(runtime.publish);
    }
    if (nextRetry() < 0.15) {
      retries.push(Effect.runFork(instance.retry));
    }
    if (nextStale() < 0.1) {
      const marked = index * shardCount + shard;
      marksOf[marked] = (marksOf[marked] ?? 0) + 1;
      later.push(Effect.runFork(instance.validity.invalidate));
    }
    if (nextLock() < 0.1) {
      const lock = locks[index * shardCount + shard] as Box<boolean>;
      Realm.update(realm, (read, write) => {
        write(lock, !read(lock));
      });
    }
    if (nextLoop() < 0.1) {
      loops.push({
        afterStop: stopBegun,
        fiber: Effect.runFork(
          runtime.handle(Loop, { shard: Math.floor(nextLoop() * shardCount) }).read
        ),
      });
    }
    if (nextImpostor() < 0.05) {
      // A second class under the name of one this runtime already named: its handle throws, before
      // and after `stop`, and every check of the run holds as it would without it.
      try {
        runtime.handle(nodeOf(index), { shard });
        failures.push(new Error(`a second class named Node${index} took a handle`));
      } catch (error) {
        if (
          !(error instanceof TypeError) ||
          error.message !== `frond: two node classes are named Node${index} in one runtime`
        ) {
          failures.push(error);
        }
      }
    }
    if (choice < 0.3) {
      readers.push({
        afterStop: stopBegun,
        fiber: Effect.runFork(
          Effect.tap(reading.read, () =>
            Effect.sync(() => {
              const running = scheduler.running();
              if (running !== undefined) {
                failures.push(new Error(`a reader resumed on job "${running}"'s stack`));
              }
            })
          )
        ),
        interrupted: false,
      });
    } else if (choice < 0.4) {
      const reader = pick(readers.filter((each) => each.fiber.pollUnsafe() === undefined));
      if (reader !== undefined) {
        reader.interrupted = true;
        later.push(Effect.runFork(Fiber.interrupt(reader.fiber)));
      }
    } else if (choice < 0.52) {
      later.push(Effect.runFork(instance.evict));
    } else if (choice < 0.55 && stopsMidRun && stepIndex >= stepCount / 2) {
      stopBegun = true;
      openCleanups();
      const stopping = Effect.runFork(runtime.stop);
      // Sometimes the caller of `stop` stops waiting; the shutdown runs on regardless.
      later.push(next() < 0.5 ? stopping : Effect.runFork(Fiber.interrupt(stopping)));
    } else if (choice < 0.7) {
      const gate = gates.shift();
      if (gate !== undefined) {
        Deferred.doneUnsafe(gate, Exit.void);
      }
      const cleanup = cleanupGates.shift();
      if (cleanup !== undefined) {
        Deferred.doneUnsafe(cleanup, Exit.void);
      }
    } else if (choice < 0.75) {
      throwing = !throwing;
    } else if (choice < 0.8) {
      // Fresh params each call, written to once the call returns: the refresh took them already.
      const chosen = pick(refreshParams);
      const params: { page: number } | undefined =
        chosen === undefined || typeof chosen === "function" ? undefined : { ...chosen };
      const refreshing = instance.refresh(typeof chosen === "function" ? chosen : params);
      if (params !== undefined) {
        params.page = writtenLater;
      }
      callers.push({
        afterStop: stopBegun,
        fiber: Effect.runFork(offTheStack(refreshing, "caller")),
        interrupted: false,
      });
    } else if (choice < 0.86) {
      const admission = pick(admissions) as Frond.Admission;
      callers.push({
        afterStop: stopBegun,
        fiber: Effect.runFork(offTheStack(instance.operations[admission](), "caller")),
        interrupted: false,
      });
    } else if (choice < 0.92) {
      // Fresh input each call, written to once the call returns: the call took it already. A
      // caller answered with a value was answered by a body that ran with its own page. Tickets
      // are called two at a time, so a call often meets one in flight that it may or may not join.
      const calls: Array<{
        readonly page: number;
        readonly calling: Effect.Effect<number, ReadError>;
      }> = [];
      if (next() < 0.4) {
        for (const ticket of [pick(tickets) as Ticket, pick(tickets) as Ticket]) {
          calls.push({ page: ticket.page, calling: instance.operations.joinTicket(ticket) });
        }
      } else {
        const page = (pick(pages) as Page).page;
        const input = { page };
        calls.push({
          page,
          calling: ((choice) =>
            choice < 0.4
              ? instance.operations.joinPage(input)
              : choice < 0.8
                ? instance.operations.latestPage(input)
                : instance.operations.optimistic(input))(next()),
        });
        input.page = writtenLater;
      }
      for (const { page, calling } of calls) {
        callers.push({
          afterStop: stopBegun,
          fiber: Effect.runFork(
            offTheStack(
              Effect.tap(calling, (answered) =>
                Effect.sync(() => {
                  if (answered !== page) {
                    failures.push(
                      new Error(`a caller of page ${page} was answered page ${answered}`)
                    );
                  }
                })
              ),
              "caller"
            )
          ),
          interrupted: false,
        });
      }
    } else if (choice < 0.97) {
      const caller = pick(callers.filter((each) => each.fiber.pollUnsafe() === undefined));
      if (caller !== undefined) {
        caller.interrupted = true;
        later.push(Effect.runFork(Fiber.interrupt(caller.fiber)));
      }
    } else {
      later.push(
        Effect.runFork(
          Effect.gen(function* () {
            for (let tick = Math.floor(next() * 20); tick > 0; tick -= 1) {
              scheduler.post("Tick", () => []);
              yield* Effect.yieldNow;
            }
          })
        )
      );
    }
    // Some steps start a workflow over an instance, written as a sign-out is: a call, then an
    // evict, and in some runs a failure after both, an interruption of its own, or a death with
    // what its call failed with, as `Effect.orDie` makes one. Two definitions, each run with an
    // input that names its instance and how its program ends: half the time the input of the run
    // before, so a run of one definition joins one with equal input and queues behind one with
    // another. Now and then a run of the definition with a schema is handed an input it refuses,
    // which runs no program and joins no run. Its choices come from a stream of their own, though
    // its call's body draws from the main one.
    if (nextWorkflow() < 0.1) {
      const workflow = nextWorkflow() < 0.5 ? SignOut : Switch;
      const refused = workflow === SignOut && nextWorkflow() < 0.1;
      const input: WorkflowInput = refused
        ? { index: -1, shard, ending: "returns" }
        : lastInput !== undefined && nextWorkflow() < 0.5
          ? { ...lastInput }
          : { index, shard, ending: endingOf(nextWorkflow()) };
      if (!refused) {
        lastInput = input;
      }
      workflowCallers.push({
        afterStop: stopBegun,
        fiber: Effect.runFork(runtime.workflow(workflow, input)),
        interrupted: false,
        ending: input.ending,
        refused,
      });
      // Sometimes a caller stops waiting on a run; the run goes on.
      const waiting = workflowCallers.filter((each) => each.fiber.pollUnsafe() === undefined);
      const leaving = waiting[Math.floor(nextWorkflow() * waiting.length)];
      if (leaving !== undefined && nextWorkflow() < 0.3) {
        leaving.interrupted = true;
        later.push(Effect.runFork(Fiber.interrupt(leaving.fiber)));
      }
    }
    // Some steps, once none of the model's work is waiting, read this step's instance, leave the
    // read, and evict the instance: the evict brings it to rest, where `inspect` no longer lists
    // it, whether the read left it `Idle` or its acquire ended first. Half of those whose instance
    // is not `Idle` evict first. A read that arrives while a close runs, that evict's or an earlier
    // one, asks for an acquire that is the node's: it runs after the close though the read left, so
    // only then is the instance evicted once more.
    const quiet =
      [...readers, ...callers, ...workflowCallers].every(
        (each) => each.fiber.pollUnsafe() !== undefined
      ) &&
      [...later, ...retries].every((fiber) => fiber.pollUnsafe() !== undefined) &&
      // A body still running, one every caller left included, keeps its instance until it ends.
      bodies.every((count) => count === 0);
    if (!stopBegun && quiet && nextAbandon() < 0.15) {
      // Its acquire may make its dependencies before the evict ends it.
      madeFor.add(index * shardCount + shard);
      const listed = () =>
        runtime
          .inspect()
          .find(
            (entry) =>
              entry.node !== "Loop" &&
              instanceOf(Number(entry.node.slice("Node".length)), entry.key as Shard) ===
                index * shardCount + shard
          );
      const before = listed()?.state;
      const evictFirst =
        nextAbandon() < 0.5 &&
        Realm.untracked(realm, (read) => read(instance.state)._tag) !== "Idle";
      // Issued in one step, so the read is issued before its evicted instance can come to rest.
      const evicting = evictFirst ? Effect.runFork(instance.evict) : undefined;
      const left = Effect.runFork(instance.read);
      for (let turns = Math.floor(nextAbandon() * 3); turns > 0; turns -= 1) {
        await turn();
      }
      await Effect.runPromise(Fiber.interrupt(left));
      await Effect.runPromise(evicting === undefined ? instance.evict : Fiber.join(evicting));
      const rests = async () => {
        for (let turns = 0; turns < 30 && listed() !== undefined; turns += 1) {
          await turn();
        }
      };
      await rests();
      // An instance at rest is not listed, so one listed as `Idle` or as failed has a close running
      // or may have.
      if (evictFirst || before === "Idle" || before === "Failed" || before === "Defect") {
        await Effect.runPromise(instance.evict);
        await rests();
      }
      const kept = listed();
      if (kept !== undefined) {
        failures.push(
          new Error(`${kept.node} ${kept.keyText} is ${kept.state}, not at rest, after its evict`)
        );
      }
    }
    // Some steps evict this step's instance and issue two `ordered` calls: one at once, and one
    // from a watcher of its state, which runs in the commit of the next job that changes it, the
    // evict's own included, which may bring the instance to rest. Each call takes its number as it is
    // issued, and the second must not overtake the first. In half of them a refresh to a page of
    // the step's own follows the first call, which must not run with that page.
    if (!stopBegun && nextOrdered() < 0.1) {
      const laterPage = nextOrdered() < 0.5 ? 1000 + stepIndex : undefined;
      const issue = (before?: number) =>
        callers.push({
          afterStop: stopBegun,
          fiber: Effect.runFork(
            offTheStack(
              Effect.suspend(() => {
                orderedIssued += 1;
                return instance.operations.ordered(
                  before === undefined
                    ? { issued: orderedIssued }
                    : { issued: orderedIssued, before }
                );
              }),
              "caller"
            )
          ),
          interrupted: false,
        });
      later.push(Effect.runFork(instance.evict));
      issue(laterPage);
      if (laterPage !== undefined) {
        callers.push({
          afterStop: stopBegun,
          fiber: Effect.runFork(offTheStack(instance.refresh({ page: laterPage }), "caller")),
          interrupted: false,
        });
      }
      let watched = true;
      const unwatch = Realm.watch(
        realm,
        (read) => read(instance.state)._tag,
        () => {
          if (watched) {
            watched = false;
            if (!stopBegun) {
              issue();
            }
          }
        }
      );
      stops.push(unwatch);
    }
    // Half the time the next operation follows with no turn between them.
    for (let turns = next() < 0.5 ? 0 : 1 + Math.floor(next() * 3); turns > 0; turns -= 1) {
      await turn();
    }
    if (!stopBegun) {
      expect({ seed, step: stepIndex, faults: inspectionFaults() }).toEqual({
        seed,
        step: stepIndex,
        faults: [],
      });
    }
  }

  // In half the runs that reach the end with the runtime running, the work comes to rest before
  // `stop`. The model watches every instance's state, so no instance rests with its value stale,
  // not held by a refresh that failed on it, and no call in its lane: such a value owes a refresh,
  // which has started by now.
  if (!stopBegun && nextRest() < 0.5) {
    for (let index = 0; index < livenessTurns; index += 1) {
      await turn();
    }
    const callOf = new Map<number, string | undefined>();
    for (const entry of runtime.inspect()) {
      if (entry.node !== "Loop") {
        const instance = instanceOf(Number(entry.node.slice("Node".length)), entry.key as Shard);
        callOf.set(instance, entry.call);
      }
    }
    const stranded: Array<number> = [];
    for (const [instance, handle] of handles) {
      const { state, validity, refreshState } = Realm.untracked(realm, (read) => ({
        state: read(handle.state),
        validity: read(handle.validity.state),
        refreshState: read(handle.refreshState),
      }));
      if (
        state._tag === "Ready" &&
        validity._tag === "Stale" &&
        refreshState._tag === "Settled" &&
        callOf.get(instance) === undefined
      ) {
        stranded.push(instance);
      }
    }
    expect({ seed, stranded }).toEqual({ seed, stranded: [] });
  }

  stopBegun = true;
  openCleanups();
  // The app disposes the realm the moment `stop` answers, as one that owns it in a scope does, so
  // a job that ran after `stop` answered would be reported writing a disposed realm.
  await Effect.runPromise(
    Effect.andThen(
      runtime.stop,
      Effect.sync(() => {
        // Once `stop` answered, no body runs, so only a token of one that succeeded shows.
        const shown = Realm.untracked(realm, (read) => shownTokens.map((box) => read(box)));
        expect({ seed, shown: shown.filter((token) => !succeededTokens.has(token)) }).toEqual({
          seed,
          shown: [],
        });
        Realm.dispose(realm);
      })
    )
  );
  await Effect.runPromise(Scope.close(outliving, Exit.void));
  expect({ seed, inspected: runtime.inspect() }).toEqual({ seed, inspected: [] });
  // The runtime's stop waits for every close its instances ordered, and for every workflow run.
  expect({ seed, closedCounts }).toEqual({ seed, closedCounts: closedCounts.map(() => 1) });
  expect({ seed, programs }).toEqual({ seed, programs: 0 });

  // A publish once `stop` returned reaches no one.
  publishNext(runtime.publish);
  const ended = (fiber: Fiber.Fiber<unknown, unknown>): boolean => fiber.pollUnsafe() !== undefined;
  for (let index = 0; index < livenessTurns; index += 1) {
    if (
      [...readers, ...callers, ...workflowCallers].every((reader) => ended(reader.fiber)) &&
      consumers.every(ended) &&
      ended(hostConsumer) &&
      ended(eventsConsumer) &&
      blocking.released === blocking.blocked
    ) {
      break;
    }
    await turn();
  }
  // Every subscription ended with `stop`, and each consumer drained what it held and completed.
  expect({ seed, consumers: consumers.map((fiber) => fiber.pollUnsafe()) }).toEqual({
    seed,
    consumers: consumers.map(() => Exit.void),
  });
  // The events stream completed with `stop`, every start it held paired with one end after it.
  expect({ seed, events: eventsConsumer.pollUnsafe() }).toEqual({ seed, events: Exit.void });
  expect({ seed, faults: eventFaults(events) }).toEqual({ seed, faults: [] });
  const liveDied = (prefix: string): number =>
    liveDefects.filter((defect) => defect.startsWith(prefix)).length;
  const died: Died = {
    acquires: acquiresDied,
    bodies: bodiesDied,
    liveRuns: liveDied("live defect ") + liveDied("live cleanup defect "),
    acquireFinalizers: finalizerDefects.length,
    liveFinalizers: liveDied("live finalizer defect "),
  };
  // A folder refused as a cycle ends its acquire as `Defect` with no body of the model's dying.
  expect({
    seed,
    ends: endFaults(
      events.filter((event) => !("node" in event) || event.node !== "Loop"),
      died
    ),
  }).toEqual({ seed, ends: [] });
  // Every read of a folder on the cycle was refused as the cycle, by its path, or answered
  // `Stopped` once the runtime's stop reached it.
  const cycle = new DependencyCycle({ path: ["Loop", "Loop", "Loop"] });
  for (const loop of loops) {
    const exit = loop.fiber.pollUnsafe();
    const stopped = Exit.fail({ _tag: "Interrupted", reason: "Stopped" });
    const refused = Exit.fail({ _tag: "Defect", defect: cycle });
    expect({ seed, answered: exit !== undefined }).toEqual({ seed, answered: true });
    const expected: unknown =
      loop.afterStop || (exit !== undefined && isStopped(exit)) ? stopped : refused;
    expect({ seed, exit: exit as unknown }).toEqual({ seed, exit: expected });
  }
  expect({ seed, spans: spanFaults(runtime.id, spans, events) }).toEqual({ seed, spans: [] });
  expect({
    seed,
    repeated: delivered.length - new Set(delivered.map((report) => report.id)).size,
    unreported: delivered.filter((report) => report.report !== "report").length,
    // A dependent answers its dependency's report, or none when that one was silenced.
    dependents: delivered.filter((report) => report.code === "DependencyFailed").length,
  }).toEqual({ seed, repeated: 0, unreported: 0, dependents: 0 });
  // Stop interrupted the sink blocked in its receive, without waiting on it.
  expect({ seed, sinkReleased: blocking.released }).toEqual({
    seed,
    sinkReleased: blocking.blocked,
  });
  const hostExit = hostConsumer.pollUnsafe();
  const hostSaw = hostExit !== undefined && Exit.isSuccess(hostExit) ? hostExit.value : [];
  expect({ seed, completed: hostExit !== undefined && Exit.isSuccess(hostExit) }).toEqual({
    seed,
    completed: true,
  });
  expect({
    seed,
    ordered: hostSaw.every((value, at) => at === 0 || value > (hostSaw[at - 1] ?? 0)),
  }).toEqual({ seed, ordered: true });
  expect({ seed, missed: mustArrive.filter((value) => !hostSaw.includes(value)) }).toEqual({
    seed,
    missed: [],
  });
  expect({ seed, afterStop: hostSaw.includes(published) }).toEqual({ seed, afterStop: false });
  // Nothing acquired once `stop` returned: no scope opened after it, and none closed again.
  expect({ seed, closedCounts }).toEqual({ seed, closedCounts: closedCounts.map(() => 1) });
  for (const stop of stops) {
    stop();
  }
  // Each instance ran its `ordered` calls in the order they were issued, across evicts.
  expect({
    seed,
    ordered: ranOrdered.filter((ran) =>
      ran.some((issued, at) => at > 0 && issued < (ran[at - 1] ?? 0))
    ),
  }).toEqual({ seed, ordered: [] });
  // How many readers and callers were answered with a `report`-class report.
  let answeredReports = 0;
  for (const reader of [...readers, ...callers]) {
    const exit = reader.fiber.pollUnsafe();
    expect({ seed, answered: exit !== undefined }).toEqual({ seed, answered: true });
    if (reader.afterStop && !reader.interrupted) {
      expect({ seed, exit }).toEqual({
        seed,
        exit: Exit.fail({ _tag: "Interrupted", reason: "Stopped" }),
      });
    }
    if (exit === undefined || Exit.isSuccess(exit)) {
      continue;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      expect({ seed, interruptedByTheModel: reader.interrupted }).toEqual({
        seed,
        interruptedByTheModel: true,
      });
      continue;
    }
    const error = Cause.findErrorOption(exit.cause);
    expect({ seed, defect: Cause.hasDies(exit.cause) }).toEqual({ seed, defect: false });
    expect(error._tag).toBe("Some");
    // A defect reaches its reader or caller as a `Defect`: one the model died with, or the cause of
    // a body that interrupted itself. A `Failed` holds only what the model failed with.
    if (error._tag === "Some" && error.value._tag === "Failed") {
      const { failure } = error.value;
      expect({ seed, failure, defect: isProbeDefect(failure) }).toEqual({
        seed,
        failure,
        defect: false,
      });
    }
    if (error._tag === "Some" && error.value._tag === "Defect") {
      const { defect } = error.value;
      expect({ seed, defect, known: isProbeDefect(defect) || Cause.isCause(defect) }).toEqual({
        seed,
        defect,
        known: true,
      });
    }
    // Every failure and defect a body met is answered with its occurrence's report: a
    // dependent's `DependencyFailed` with its dependency's, and a body that interrupted itself,
    // answered as a defect holding the cause, with a defect's. An acquire's `Hushed` is silenced
    // by its class and a call's `Muted` by a wrap, so neither has one, nor a dependent that met
    // it.
    if (error._tag === "Some" && error.value._tag !== "Interrupted") {
      const report = Frond.Report.from(error.value);
      if (report?.report === "report") {
        answeredReports += 1;
      }
      const met =
        error.value._tag === "Failed" && error.value.failure instanceof Frond.DependencyFailed;
      const silenced =
        error.value._tag === "Failed" &&
        (rootOf(error.value.failure) === hushed || rootOf(error.value.failure) === muted);
      expect({
        seed,
        reported: report !== undefined,
        outcome: met ? undefined : report?.outcome,
      }).toEqual({
        seed,
        reported: !silenced,
        outcome: met || silenced ? undefined : error.value._tag === "Failed" ? "Failure" : "Defect",
      });
    }
  }
  // A workflow's caller is answered with the program's own exit, or `Stopped` once stop began; it
  // ends by an interruption alone only when the model made it leave.
  for (const caller of workflowCallers) {
    const exit = caller.fiber.pollUnsafe();
    expect({ seed, answered: exit !== undefined }).toEqual({ seed, answered: true });
    if (caller.afterStop && !caller.interrupted) {
      expect({ seed, exit }).toEqual({
        seed,
        exit: Exit.fail({ _tag: "Interrupted", reason: "Stopped" }),
      });
    }
    if (exit === undefined || Exit.isSuccess(exit)) {
      continue;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      expect({ seed, leftByTheModel: caller.interrupted }).toEqual({ seed, leftByTheModel: true });
      continue;
    }
    // A refused input dies where it was made, before stop began, as a misuse does.
    if (caller.refused && !caller.afterStop) {
      expect({ seed, refused: String(Cause.squash(exit.cause)) }).toEqual({
        seed,
        refused: "Error: frond: workflow SignOut was run with an input its schema refuses",
      });
      continue;
    }
    const error = Cause.findErrorOption(exit.cause);
    const answered = (error._tag === "Some" ? error.value : Cause.squash(exit.cause)) as ReadError;
    // A defect reaches a caller only from a program that interrupted itself or died.
    const died = caller.ending === "interrupts" || caller.ending === "dies";
    expect({
      seed,
      expected:
        answered._tag === "Failed" ||
        answered._tag === "Interrupted" ||
        (answered._tag === "Defect" && died),
    }).toEqual({ seed, expected: true });
    if (answered._tag === "Interrupted") {
      continue;
    }
    // A program that died with what its call failed with is answered with a defect holding that
    // answer: it met the call's occurrence again, so its callers are answered with the call's
    // report when that one reached the reporters. When the call's was silenced, the death is a
    // crash no tracker heard of, so it has a workflow report. Any other failure or defect of a
    // program, its self-interruption included, has a workflow report.
    const report = Frond.Report.from(answered);
    if (report?.report === "report") {
      answeredReports += 1;
    }
    if (
      answered._tag === "Defect" &&
      isFiled(answered.defect) &&
      Frond.Report.from(answered.defect)?.report === "report"
    ) {
      expect({ seed, report: report?.id }).toEqual({
        seed,
        report: Frond.Report.from(answered.defect)?.id,
      });
    } else {
      expect({ seed, kind: report?.work.kind, outcome: report?.outcome }).toEqual({
        seed,
        kind: "workflow",
        outcome: answered._tag === "Failed" ? "Failure" : "Defect",
      });
    }
  }
  // The reporter is a class: when any caller was answered with a reported occurrence, its
  // `receive`, read through the reporter itself, received reports.
  expect({ seed, received: answeredReports === 0 || delivered.length > 0 }).toEqual({
    seed,
    received: true,
  });
  // A body that died is logged only when its settle answers no caller, which the model does not
  // track, so it is logged at most once for each body that died of its own defect.
  const unheard = failures.filter((error) => selfInterruptedDefects.some((each) => each === error));
  expect({ seed, unheard: new Set(unheard).size }).toEqual({ seed, unheard: unheard.length });
  const reported = failures.filter(
    (error) =>
      !isWatchDefect(error) &&
      error !== "body defect" &&
      error !== "acquire defect" &&
      !unheard.includes(error)
  );
  const bodiesLogged = failures.filter((error) => error === "body defect").length;
  // An acquire that died is logged when its settle answers no reader, such as one whose readers
  // all left or one an evict made stale, which the model does not track either, so at most once
  // for each acquire that died.
  const acquiresLogged = failures.filter((error) => error === "acquire defect").length;
  expect({ seed, acquiresLogged: acquiresLogged <= acquiresDied }).toEqual({
    seed,
    acquiresLogged: true,
  });
  expect({ seed, failures: [...reported].sort() }).toEqual({
    seed,
    failures: [...liveDefects, ...finalizerDefects, ...callDefects].sort(),
  });
  expect({ seed, bodiesLogged: bodiesLogged <= bodiesDied - cleanups }).toEqual({
    seed,
    bodiesLogged: true,
  });
  await Effect.runPromise(Effect.forEach(later, Fiber.await, { discard: true }));
  const retried = await Effect.runPromise(Effect.forEach(retries, Fiber.await));
  expect({ seed, retried }).toEqual({ seed, retried: retries.map(() => Exit.void) });
};

describe("the glue model", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    test(`seed ${seed}`, () => runModel(seed));
  }
});

// A second seeded model, of who owns a node's work, on one keyed node with its own runner, so the
// glue model's seeds above keep every choice they made. The node `Ledger` holds a page, under
// params and manual validity, at two shards. Every body waits on a gate the model opens: its
// acquire, which the model lets succeed or fail, and whose cleanup after a failure waits on a
// second gate, so a failed attempt's close runs until the model ends it; its refresh, which takes
// the page from its params; its `save` operation, under `join`, which writes its token into a
// journal stage; and its `post` operation, under `queue`, which says `Journal.invalidate` however
// its body ends. Each step, from the seed: a read, a read's leave, a save, a second caller joining
// a running save, a save caller's leave, a post, a post caller's leave, a refresh with a page, a
// refresh caller's leave, a mark
// stale followed by a read, an invalidate during a refresh, an evict, a retry of a failed node,
// a body let finish, alone or with every caller of a save leaving in that same turn, a save queued
// behind a running body whose caller leaves in the
// turn that body is let finish, a failed attempt's close let end, or the turns. Then every gate
// opens and the runtime stops. Each run checks, each check under its own name:
// - lastCallerLeaves: a save whose every caller had left when its body was let finish lands nothing.
// - lateLeave: a save whose every caller leaves in the turn its body is let finish shows its token
//   only if its stage's section ended: a stage whose section ended lands, whoever left after.
// - queuedLeaves: a queued save whose callers leave in the turn the body ahead of it is let
//   finish never starts its body.
// - loadsFinish: no acquire body is interrupted, though every reader of the loading node left, a
//   save's caller waiting on the load included, unless an evict or the stop came while it ran.
// - refreshLands: no refresh body a caller called is interrupted, though every caller left, unless
//   an evict or the stop came while it ran.
// - refreshValidity: a refresh body sees the node's validity on both sides of its gate.
// - staleBurst: simultaneous reads of a stale value post at most one refresh job.
// - staleRefreshLands: no refresh body that a read of a stale value started, with no caller, is
//   interrupted, unless an evict or the stop came while it ran.
// - evictRests: once an evicted node came to rest `Idle`, its next acquire runs with the key's
//   first params, whatever params it held before.
// - retryDuringClose: a retry issued while a failed attempt's close runs makes the node acquire
//   once that close ends, with no read after it.
// - postMarks: every post that ends on a live incarnation, whatever its end, leaves the value
//   Stale in the update that ends it, read from the runtime's events.
// - ownLaneRefused: a `relay` body, which awaits a post of its own node through its handle, is
//   refused at once and runs to its end, though it shares the lane with the post it awaits.
// A failure names its seed and its check, so it replays.
const lifecycleSeeds = 150;
/** Lets the forked fibers and the scheduler's jobs run for a while. */
const lifecycleTurns = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn += 1) {
    yield* Effect.yieldNow;
  }
});
const lifecycleSteps = 40;
type LifecycleCheck =
  | "lastCallerLeaves"
  | "lateLeave"
  | "queuedLeaves"
  | "loadsFinish"
  | "refreshLands"
  | "refreshValidity"
  | "staleBurst"
  | "staleRefreshLands"
  | "evictRests"
  | "retryDuringClose"
  | "postMarks"
  | "ownLaneRefused";
/** What the seeds reached, counted where it happens, so each check is shown to have been tried. */
const lifecycleReached: Record<LifecycleCheck, number> = {
  lastCallerLeaves: 0,
  lateLeave: 0,
  queuedLeaves: 0,
  loadsFinish: 0,
  refreshLands: 0,
  refreshValidity: 0,
  staleBurst: 0,
  staleRefreshLands: 0,
  evictRests: 0,
  retryDuringClose: 0,
  postMarks: 0,
  ownLaneRefused: 0,
};
type LifecycleStep =
  | "read"
  | "leaveRead"
  | "save"
  | "join"
  | "leaveSave"
  | "post"
  | "leavePost"
  | "relay"
  | "refresh"
  | "leaveRefresh"
  | "stale"
  | "invalidateRefresh"
  | "evict"
  | "retry"
  | "finish"
  | "finishLeaving"
  | "finishQueuedLeaving"
  | "endClose"
  | "turns";
const lifecycleWeights: Record<LifecycleStep, number> = {
  read: 3,
  leaveRead: 2,
  save: 2,
  join: 1,
  leaveSave: 1,
  post: 1,
  leavePost: 1,
  relay: 1,
  refresh: 2,
  leaveRefresh: 1,
  stale: 1,
  invalidateRefresh: 1,
  evict: 1,
  retry: 2,
  finish: 4,
  finishLeaving: 1,
  finishQueuedLeaving: 1,
  endClose: 1,
  turns: 2,
};
const lifecycleSteppers = Object.keys(lifecycleWeights) as ReadonlyArray<LifecycleStep>;
const lifecycleTotal = lifecycleSteppers.reduce((sum, step) => sum + lifecycleWeights[step], 0);

/** A body that started, and the gate it waits on. */
interface LifecycleBody {
  readonly kind: "acquire" | "refresh" | "save" | "post";
  readonly shard: number;
  readonly gate: Deferred.Deferred<void>;
  /** The evicts of its shard counted as it started, so an evict since is seen. */
  readonly evictsAtStart: number;
  /** For a refresh: whether a caller of `refresh` was waiting as it started. */
  readonly called: boolean;
  /** For a save: its token. */
  readonly token: number;
  opened: boolean;
  /** For an acquire: whether it fails once its gate opens. */
  fails: boolean;
  interrupted: boolean;
  /** Whether the stop had begun when it was interrupted. */
  interruptedInStop: boolean;
}

/** A failed acquire's close, held until the model ends it. */
interface LifecycleClose {
  readonly shard: number;
  readonly gate: Deferred.Deferred<void>;
  opened: boolean;
}

/** A save's caller, with the token it called with. */
interface SaveCaller {
  readonly token: number;
  readonly shard: number;
  readonly fiber: Fiber.Fiber<Exit.Exit<void, unknown>>;
}

const runLifecycle = (
  seed: number
): Promise<ReadonlyArray<{ readonly check: LifecycleCheck; readonly detail: string }>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const next = random(1_900_000 + seed);
      const faults: Array<{ check: LifecycleCheck; detail: string }> = [];
      const fault = (check: LifecycleCheck, detail: string): void => {
        faults.push({ check, detail: `seed ${seed}: ${check}: ${detail}` });
      };
      const failures: Array<unknown> = [];
      const realm = Realm.make();
      const jobs = yield* makeScheduler((error) => failures.push(error));
      let refreshPosts = 0;
      const scheduler: typeof jobs = {
        ...jobs,
        post(label, job, done) {
          if (label === refreshName) refreshPosts += 1;
          jobs.post(label, job, done);
        },
      };
      const runtime = yield* makeRuntime({ closeTimeout: "unbounded", realm, scheduler });
      const events: Array<Frond.RuntimeEvent> = [];
      yield* Effect.forkDetach(
        Stream.runForEach(runtime.events, (event) => Effect.sync(() => events.push(event))),
        { startImmediately: true }
      );
      const shards = [0, 1] as const;
      const landed = shards.map(() => Box.make<ReadonlyArray<number>>(realm, []));
      const bodies: Array<LifecycleBody> = [];
      const closes: Array<LifecycleClose> = [];
      const evicts = shards.map(() => 0);
      const acquires = shards.map(() => 0);
      const reads = shards.map(() => 0);
      let stopBegun = false;
      // The shards whose evict has not yet been seen to come to rest, and those that came to rest
      // with params other than the key's first, until their next acquire.
      const evicting = new Set<number>();
      const rested = new Set<number>();
      const paramsAtEvict = shards.map(() => 0);
      // A retry issued while a failed attempt's close ran: the acquires counted then, and the
      // reads, so a read since makes the check moot.
      const retries = new Map<number, { readonly acquires: number; readonly reads: number }>();
      const refreshers = shards.map((): Array<Fiber.Fiber<unknown>> => []);
      // Whether a caller called `refresh` on the shard since its last refresh body started, so a
      // body is told apart from one a read of a stale value started.
      const refreshCalled = shards.map(() => false);
      const saveCallers: Array<SaveCaller> = [];
      const posters: Array<Fiber.Fiber<unknown>> = [];
      // Each relay body's end: refused once its awaited post was refused, else still waiting.
      const relays: Array<{ shard: number; refused: boolean }> = [];
      // A shard's post through its handle, set once the handles are made: the class cannot name
      // its own handle's type.
      let postOf = (_shard: number): Effect.Effect<void, unknown> => Effect.void;
      const readers = shards.map((): Array<Fiber.Fiber<unknown>> => []);
      // The saves let finish with every caller gone, and with every caller leaving in that turn.
      const leftBefore = new Set<number>();
      const leftLate = new Set<number>();
      // The save tokens whose stage's section ended, which alone may show.
      const sectionsEnded = new Set<number>();
      // The queued saves whose callers left as the body ahead of them was let finish.
      const leftQueued = new Set<number>();

      /** Waits on a body's gate, noting an interrupt. */
      const waitOn = (body: LifecycleBody) =>
        Effect.onInterrupt(Deferred.await(body.gate), () =>
          Effect.sync(() => {
            body.interrupted = true;
            body.interruptedInStop = stopBegun;
          })
        );
      const startBody = (kind: LifecycleBody["kind"], shard: number, token = 0): LifecycleBody => {
        const body: LifecycleBody = {
          kind,
          shard,
          gate: Deferred.makeUnsafe<void>(),
          evictsAtStart: evicts[shard] ?? 0,
          called: kind === "refresh" && (refreshCalled[shard] ?? false),
          token,
          opened: false,
          fails: false,
          interrupted: false,
          interruptedInStop: false,
        };
        if (kind === "refresh") {
          refreshCalled[shard] = false;
        }
        if (kind === "refresh" && !body.called) {
          lifecycleReached.staleRefreshLands += 1;
        }
        bodies.push(body);
        return body;
      };

      class Ledger extends Frond.Node(
        {
          name: "Ledger",
          key: Frond.Key.structure<{ readonly shard: number }>(),
          result: Frond.Result.type<{ page: number }>(),
          params: Frond.Params((): Page => ({ page: 0 })),
          resultValidity: { policy: "manual" },
        },
        {
          acquire: Frond.Acquire(
            function* (ctx) {
              const shard = ctx.key.shard;
              acquires[shard] = (acquires[shard] ?? 0) + 1;
              if (rested.has(shard)) {
                rested.delete(shard);
                lifecycleReached.evictRests += 1;
                if (ctx.params.page !== 0) {
                  fault(
                    "evictRests",
                    `shard ${shard} came to rest after an evict at page ${paramsAtEvict[shard]}, and acquired again at page ${ctx.params.page}`
                  );
                }
              }
              const body = startBody("acquire", shard);
              const close: LifecycleClose = {
                shard,
                gate: Deferred.makeUnsafe<void>(),
                opened: false,
              };
              // After a failure the close waits until the model ends it; otherwise it is quick.
              yield* Effect.addFinalizer(() => Deferred.await(close.gate));
              yield* Effect.onExit(waitOn(body), () =>
                Effect.sync(() => {
                  if (body.fails && body.opened) {
                    closes.push(close);
                  } else {
                    Deferred.doneUnsafe(close.gate, Exit.void);
                  }
                })
              );
              if (body.fails) {
                return yield* Effect.fail("unavailable" as const);
              }
              return { page: ctx.params.page };
            },
            { timeout: "unbounded" }
          ),
          operations: {
            save: Frond.Operation(
              function* (ctx, token: number) {
                const shard = ctx.key.shard;
                const box = landed[shard] as Box<ReadonlyArray<number>>;
                yield* Frond.Journal.stage((stage) =>
                  Effect.andThen(
                    Frond.Journal.update(stage, (read, write) => {
                      write(box, [...read(box), token]);
                    }),
                    Effect.tap(waitOn(startBody("save", shard, token)), () =>
                      Effect.sync(() => sectionsEnded.add(token))
                    )
                  )
                );
              },
              { admission: "join", timeout: "unbounded" }
            ),
            post: Frond.Operation(
              function* (ctx) {
                // However its wait ends, the post marks its value Stale on its way out.
                yield* Effect.ensuring(
                  waitOn(startBody("post", ctx.key.shard)),
                  Frond.Journal.invalidate
                );
              },
              { admission: "queue", timeout: "unbounded" }
            ),
            relay: Frond.Operation(
              function* (ctx) {
                const relay = { shard: ctx.key.shard, refused: false };
                relays.push(relay);
                const exit = yield* Effect.exit(postOf(ctx.key.shard));
                relay.refused = Exit.isFailure(exit) && String(exit).includes("on its own lane");
              },
              { admission: "queue", timeout: "unbounded" }
            ),
          },
          refresh: Frond.Refresh(
            function* (ctx) {
              const shard = ctx.key.shard;
              const body = startBody("refresh", shard);
              const validity = ctx.validity.state;
              const checkValidity = () => {
                const seen = Source.peek(validity)._tag;
                const expected = Source.peek(handleOf(shard).validity.state)._tag;
                if (seen !== expected) {
                  fault("refreshValidity", `shard ${shard} saw ${seen}, expected ${expected}`);
                }
                return expected;
              };
              const before = checkValidity();
              yield* waitOn(body);
              const after = checkValidity();
              if (before === "Current" && after === "Stale") {
                lifecycleReached.refreshValidity += 1;
              }
              ctx.result.page = ctx.params.page;
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const handles = shards.map((shard) => runtime.handle(Ledger, { shard }));
      const handleOf = (shard: number) => handles[shard] ?? (handles[0] as (typeof handles)[0]);
      postOf = (shard) => handleOf(shard).operations.post();
      const stateOf = (shard: number) =>
        Realm.untracked(realm, (read) => read(handleOf(shard).state))._tag;
      const pageOf = (shard: number) =>
        Realm.untracked(realm, (read) => read(handleOf(shard).params)).page;
      const pending = <F extends { readonly pollUnsafe: () => unknown }>(
        fibers: ReadonlyArray<F>
      ) => fibers.filter((fiber) => fiber.pollUnsafe() === undefined);
      const pickOne = <T>(items: ReadonlyArray<T>): T | undefined =>
        items[Math.floor(next() * items.length)];
      const fork = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.forkChild(Effect.exit(effect), { startImmediately: true });
      const runningSaves = () =>
        bodies.filter((body) => body.kind === "save" && !body.opened && !body.interrupted);
      const callersOf = (token: number) => saveCallers.filter((caller) => caller.token === token);
      const running = (kind: LifecycleBody["kind"], shard: number) =>
        bodies.some(
          (body) => body.kind === kind && body.shard === shard && !body.opened && !body.interrupted
        );

      /** Checks what a quiet point shows: a rest after an evict, and a retry's acquire. */
      const atQuiet = (): void => {
        // A refresh whose callers all left before its body started, and that nothing runs ahead of,
        // started no body, so the shard may be refreshed again.
        for (const shard of shards) {
          const idleLane = !bodies.some(
            (body) => body.shard === shard && !body.opened && !body.interrupted
          );
          if (idleLane && pending(refreshers[shard] ?? []).length === 0) {
            refreshCalled[shard] = false;
          }
        }
        for (const shard of evicting) {
          if (stateOf(shard) === "Idle") {
            evicting.delete(shard);
            if (paramsAtEvict[shard] !== 0) {
              rested.add(shard);
            }
          }
        }
        for (const [shard, retry] of retries) {
          if (closes.some((close) => close.shard === shard && !close.opened)) {
            continue;
          }
          retries.delete(shard);
          if ((reads[shard] ?? 0) !== retry.reads) {
            continue;
          }
          lifecycleReached.retryDuringClose += 1;
          if ((acquires[shard] ?? 0) === retry.acquires) {
            fault(
              "retryDuringClose",
              `shard ${shard} was retried while its failed attempt closed, and did not acquire once the close ended; it is ${stateOf(shard)}`
            );
          }
        }
      };
      /** Opens a body's gate; an acquire fails three times in ten. */
      const finish = (body: LifecycleBody): void => {
        body.opened = true;
        body.fails = body.kind === "acquire" && next() < 0.3;
        Deferred.doneUnsafe(body.gate, Exit.void);
      };

      const pick = (): LifecycleStep => {
        let roll = next() * lifecycleTotal;
        for (const step of lifecycleSteppers) {
          roll -= lifecycleWeights[step];
          if (roll < 0) {
            return step;
          }
        }
        return "turns";
      };
      let token = 0;
      for (let count = 0; count < lifecycleSteps; count += 1) {
        const shard = next() < 0.5 ? 0 : 1;
        switch (pick()) {
          case "read":
            reads[shard] = (reads[shard] ?? 0) + 1;
            readers[shard]?.push(yield* fork(handleOf(shard).read));
            break;
          case "leaveRead": {
            const waiting = pending(readers[shard] ?? []);
            pickOne(waiting)?.interruptUnsafe();
            if (waiting.length === 1 && running("acquire", shard)) {
              lifecycleReached.loadsFinish += 1;
            }
            break;
          }
          case "save": {
            if (runningSaves().some((body) => body.shard === shard)) {
              break;
            }
            token += 1;
            const fiber = yield* fork(handleOf(shard).operations.save(token));
            saveCallers.push({ token, shard, fiber });
            break;
          }
          case "join": {
            const running = pickOne(runningSaves());
            if (running !== undefined) {
              const fiber = yield* fork(handleOf(running.shard).operations.save(running.token));
              saveCallers.push({ token: running.token, shard: running.shard, fiber });
            }
            break;
          }
          case "leaveSave": {
            const caller = pickOne(
              saveCallers.filter((each) => each.fiber.pollUnsafe() === undefined)
            );
            if (caller === undefined) {
              break;
            }
            caller.fiber.interruptUnsafe();
            const body = runningSaves().find((each) => each.token === caller.token);
            const waiting = pending(callersOf(caller.token).map((each) => each.fiber));
            if (body !== undefined && waiting.length === 0) {
              lifecycleReached.lastCallerLeaves += 1;
              leftBefore.add(caller.token);
            }
            break;
          }
          case "post":
            posters.push(yield* fork(handleOf(shard).operations.post()));
            break;
          case "leavePost":
            pickOne(pending(posters))?.interruptUnsafe();
            break;
          case "relay":
            posters.push(yield* fork(handleOf(shard).operations.relay()));
            break;
          case "refresh": {
            const own = refreshers[shard] ?? [];
            if (
              !(refreshCalled[shard] ?? false) &&
              !running("refresh", shard) &&
              stateOf(shard) === "Ready"
            ) {
              refreshCalled[shard] = true;
              own.push(yield* fork(handleOf(shard).refresh({ page: 1 + Math.floor(next() * 2) })));
            }
            break;
          }
          case "leaveRefresh": {
            const waiting = pending(refreshers[shard] ?? []);
            pickOne(waiting)?.interruptUnsafe();
            if (waiting.length === 1 && running("refresh", shard)) {
              lifecycleReached.refreshLands += 1;
            }
            break;
          }
          case "stale":
            if (stateOf(shard) === "Ready" && !(refreshCalled[shard] ?? false)) {
              yield* handleOf(shard).validity.invalidate;
              const before = refreshPosts;
              const size = 2 + (seed % 4);
              for (let index = 0; index < size; index += 1) {
                reads[shard] = (reads[shard] ?? 0) + 1;
                readers[shard]?.push(yield* fork(handleOf(shard).read));
              }
              yield* lifecycleTurns;
              const posted = refreshPosts - before;
              if (posted > 0) lifecycleReached.staleBurst += 1;
              if (posted > 1) {
                fault(
                  "staleBurst",
                  `${size} reads on shard ${shard} posted ${posted} refresh jobs`
                );
              }
            }
            break;
          case "invalidateRefresh":
            if (running("refresh", shard)) {
              yield* handleOf(shard).validity.invalidate;
            }
            break;
          case "evict":
            evicts[shard] = (evicts[shard] ?? 0) + 1;
            paramsAtEvict[shard] = pageOf(shard);
            evicting.add(shard);
            rested.delete(shard);
            yield* fork(handleOf(shard).evict);
            break;
          case "retry":
            if (
              stateOf(shard) === "Failed" &&
              closes.some((close) => close.shard === shard && !close.opened)
            ) {
              retries.set(shard, {
                acquires: acquires[shard] ?? 0,
                reads: reads[shard] ?? 0,
              });
            }
            if (stateOf(shard) === "Failed") {
              yield* fork(handleOf(shard).retry);
            }
            break;
          case "finish": {
            const body = bodies.find((each) => !each.opened && !each.interrupted);
            if (body === undefined) {
              break;
            }
            finish(body);
            break;
          }
          case "finishLeaving": {
            // The latest save still running is let finish, its callers leaving in that same turn.
            const body = runningSaves().at(-1);
            if (body === undefined) {
              break;
            }
            const waiting = pending(callersOf(body.token).map((caller) => caller.fiber));
            if (waiting.length > 0) {
              lifecycleReached.lateLeave += 1;
              leftLate.add(body.token);
            }
            const before = next() < 0.5;
            if (before) {
              for (const fiber of waiting) {
                fiber.interruptUnsafe();
              }
            }
            finish(body);
            if (!before) {
              for (const fiber of waiting) {
                fiber.interruptUnsafe();
              }
            }
            break;
          }
          case "finishQueuedLeaving": {
            // A save queued behind the body running on the shard, which is let finish as the
            // save's callers leave in that same turn, sometimes two at once.
            const ahead = bodies.find(
              (each) => each.shard === shard && !each.opened && !each.interrupted
            );
            if (ahead === undefined) {
              break;
            }
            token += 1;
            const waiting: Array<SaveCaller["fiber"]> = [];
            for (let index = 0; index < 1 + (seed % 2); index += 1) {
              const fiber = yield* fork(handleOf(shard).operations.save(token));
              saveCallers.push({ token, shard, fiber });
              waiting.push(fiber);
            }
            yield* lifecycleTurns;
            if (bodies.some((each) => each.kind === "save" && each.token === token)) {
              break;
            }
            lifecycleReached.queuedLeaves += 1;
            leftQueued.add(token);
            // Leave from the continuation of a mark stale as the gate ahead opens.
            yield* Effect.forkChild(
              Effect.andThen(
                handleOf(shard).validity.invalidate,
                Effect.sync(() => {
                  for (const fiber of waiting) fiber.interruptUnsafe();
                })
              ),
              { startImmediately: true }
            );
            finish(ahead);
            break;
          }
          case "endClose": {
            const close = closes.find((each) => !each.opened);
            if (close !== undefined) {
              close.opened = true;
              Deferred.doneUnsafe(close.gate, Exit.void);
            }
            break;
          }
          case "turns":
            yield* lifecycleTurns;
            break;
        }
        yield* lifecycleTurns;
        atQuiet();
      }

      // Every body and close finishes, then the stop.
      for (let round = 0; round < 50; round += 1) {
        const body = bodies.find((each) => !each.opened && !each.interrupted);
        const close = closes.find((each) => !each.opened);
        if (body === undefined && close === undefined) {
          break;
        }
        if (body !== undefined) {
          finish(body);
        }
        if (close !== undefined) {
          close.opened = true;
          Deferred.doneUnsafe(close.gate, Exit.void);
        }
        yield* lifecycleTurns;
        atQuiet();
      }
      stopBegun = true;
      const stopping = yield* fork(runtime.stop);
      for (let round = 0; round < 20 && stopping.pollUnsafe() === undefined; round += 1) {
        for (const each of [...bodies, ...closes]) {
          if (!each.opened) {
            each.opened = true;
            Deferred.doneUnsafe(each.gate, Exit.void);
          }
        }
        yield* lifecycleTurns;
      }

      // A body interrupted, though no evict came while it ran and the stop had not begun.
      for (const body of bodies) {
        if (
          !body.interrupted ||
          body.interruptedInStop ||
          (evicts[body.shard] ?? 0) !== body.evictsAtStart
        ) {
          continue;
        }
        if (body.kind === "acquire") {
          fault("loadsFinish", `an acquire of shard ${body.shard} was interrupted with no evict`);
        } else if (body.kind === "refresh") {
          fault(
            body.called ? "refreshLands" : "staleRefreshLands",
            `a refresh of shard ${body.shard} ${body.called ? "a caller called" : "that no caller called"} was interrupted with no evict`
          );
        }
      }
      for (const token of leftQueued) {
        const started = bodies.find((body) => body.kind === "save" && body.token === token);
        if (started !== undefined) {
          fault(
            "queuedLeaves",
            `save ${token} of shard ${started.shard} started its body, though all its callers left while it was queued`
          );
        }
      }
      // A save's token lands exactly when one of its callers is answered with success.
      const shown = shards.map((shard) =>
        Realm.untracked(realm, (read) => read(landed[shard] as Box<ReadonlyArray<number>>))
      );
      for (const token of leftLate) {
        const callers = callersOf(token);
        const shard = callers[0]?.shard ?? 0;
        if (!sectionsEnded.has(token) && (shown[shard] ?? []).includes(token)) {
          fault(
            "lateLeave",
            `save ${token} of shard ${shard} landed, though its section never ended`
          );
        }
      }
      for (const token of leftBefore) {
        const callers = callersOf(token);
        const answered = callers.some((caller) => {
          const exit = caller.fiber.pollUnsafe();
          return exit !== undefined && Exit.isSuccess(exit) && Exit.isSuccess(exit.value);
        });
        const shard = callers[0]?.shard ?? 0;
        if (!answered && (shown[shard] ?? []).includes(token)) {
          fault(
            "lastCallerLeaves",
            `save ${token} of shard ${shard} landed, though every caller left`
          );
        }
      }
      // A relay body that started was refused, whatever else its lane held.
      for (const relay of relays) {
        lifecycleReached.ownLaneRefused += 1;
        if (!relay.refused) {
          fault("ownLaneRefused", `a relay on shard ${relay.shard} was not refused`);
        }
      }
      // Every post that ended on a live incarnation left its value Stale: replayed from the events,
      // each incarnation's value starts Current and moves with each validity change.
      yield* lifecycleTurns;
      const validity = new Map<string, string>();
      const ended = new Set<string>();
      for (const event of events) {
        if (!("node" in event)) {
          continue;
        }
        const incarnation = `${event.keyText} ${event.incarnation}`;
        if (event._tag === "ValidityChanged") {
          validity.set(incarnation, event.validity);
        } else if (event._tag === "IncarnationEnded") {
          ended.add(incarnation);
        } else if (event._tag === "CallEnded" && event.call === "post" && !ended.has(incarnation)) {
          lifecycleReached.postMarks += 1;
          if ((validity.get(incarnation) ?? "Current") !== "Stale") {
            fault(
              "postMarks",
              `post on job ${event.job} of ${incarnation} ended ${event.end} with its value Current`
            );
          }
        }
      }
      return faults;
    })
  );

/** Each seed's faults, run once and shared by the checks. */
const lifecycleRuns = new Map<number, ReturnType<typeof runLifecycle>>();
const lifecycleFaults = async (check: LifecycleCheck): Promise<ReadonlyArray<string>> => {
  const found: Array<string> = [];
  for (let seed = 1; seed <= lifecycleSeeds; seed += 1) {
    const faults = lifecycleRuns.get(seed) ?? runLifecycle(seed);
    lifecycleRuns.set(seed, faults);
    for (const each of await faults) {
      if (each.check === check) {
        found.push(each.detail);
      }
    }
  }
  return found;
};

describe("the lifecycle model", () => {
  test("a save whose every caller left before its body ended lands nothing", async () => {
    expect(await lifecycleFaults("lastCallerLeaves")).toEqual([]);
  });

  test("a save whose every caller leaves in the turn its body ends lands only an ended section", async () => {
    expect(await lifecycleFaults("lateLeave")).toEqual([]);
  });

  test("a queued save whose callers leave as the body ahead of it ends never starts its body", async () => {
    expect(await lifecycleFaults("queuedLeaves")).toEqual([]);
  });

  test("a load runs to its end though every reader of the node left", async () => {
    expect(await lifecycleFaults("loadsFinish")).toEqual([]);
  });

  test("a refresh runs to its end though every caller of it left", async () => {
    expect(await lifecycleFaults("refreshLands")).toEqual([]);
  });

  test("a refresh body sees the node's validity, including an invalidate while it waits", async () => {
    expect(await lifecycleFaults("refreshValidity")).toEqual([]);
  });

  test("a burst of stale reads posts at most one automatic refresh", async () => {
    expect(await lifecycleFaults("staleBurst")).toEqual([]);
  });

  test("a stale value's refresh, which no caller called, runs to its end", async () => {
    expect(await lifecycleFaults("staleRefreshLands")).toEqual([]);
  });

  test("an evicted node that came to rest acquires next with its key's first params", async () => {
    expect(await lifecycleFaults("evictRests")).toEqual([]);
  });

  test("a retry issued while a failed attempt's close runs acquires once the close ends", async () => {
    expect(await lifecycleFaults("retryDuringClose")).toEqual([]);
  });

  test("a post that invalidates on its way out leaves its value Stale however it ends", async () => {
    expect(await lifecycleFaults("postMarks")).toEqual([]);
  });

  test("a body that awaits a call of its own node is refused, not left waiting", async () => {
    expect(await lifecycleFaults("ownLaneRefused")).toEqual([]);
  });

  test("the seeds reach every check", async () => {
    for (let seed = 1; seed <= lifecycleSeeds; seed += 1) {
      await (lifecycleRuns.get(seed) ?? runLifecycle(seed));
    }
    expect(
      Object.fromEntries(
        Object.entries(lifecycleReached).map(([check, count]) => [check, count > 0])
      )
    ).toEqual({
      lastCallerLeaves: true,
      lateLeave: true,
      queuedLeaves: true,
      loadsFinish: true,
      refreshLands: true,
      refreshValidity: true,
      staleBurst: true,
      staleRefreshLands: true,
      evictRests: true,
      retryDuringClose: true,
      postMarks: true,
      ownLaneRefused: true,
    });
  });
});

// Changing page restarts the feed. Hold the old run in interruption cleanup
// until the session's cascade closes the feed, possibly at its deadline.
function restartDuringClose(pages: number, late: boolean) {
  return Effect.gen(function* () {
    const runtime = yield* Testing.start({ closeTimeout: "1 second" });
    const active = open();
    const held = open();
    const closing = open();
    const finished = open();
    const entered: number[] = [];
    class Session extends Frond.Node(
      { name: "Session", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.session.result);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          entered.push(ctx.params.page);
          release(active);
          yield* Effect.ensuring(
            Effect.never,
            Effect.gen(function* () {
              release(closing);
              yield* Deferred.await(held);
              release(finished);
            })
          );
        }),
      }
    ) {}
    const feed = runtime.handle(Feed);
    const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
      startImmediately: true,
    });
    yield* feed.read;
    yield* Deferred.await(active);
    for (let page = 2; page <= pages; page++) {
      yield* feed.refresh({ page });
      yield* Deferred.await(closing);
    }
    yield* runtime.handle(Session).evict;
    yield* Deferred.await(closing);
    yield* TestClock.adjust("999 millis");
    if (late) yield* TestClock.adjust("1 millis");
    else release(held);
    const stopped = yield* Effect.exit(runtime.stop);
    const events = yield* Fiber.join(recording);
    Realm.dispose(runtime.realm);
    release(held);
    yield* Deferred.await(finished);
    yield* turns;
    expect(entered).toEqual([1]);
    if (late) {
      const error = Exit.isFailure(stopped) ? Cause.squash(stopped.cause) : undefined;
      if (!(error instanceof AggregateError)) throw Error("Expected one close timeout");
      expect(error.errors).toEqual([expect.any(Frond.TimedOut)]);
    } else expect(stopped).toEqual(Exit.void);
    expect(eventFaults(events)).toEqual([]);
    const closed = events.find((event) => event._tag === "CloseEnded" && event.node === "Feed");
    if (!closed || closed._tag !== "CloseEnded") throw Error("Feed did not close");
    expect(closed.end).toBe(late ? "Defect" : "Success");
    const starts = events.filter((event) => event._tag === "LiveStarted");
    const ends = events.filter((event) => event._tag === "LiveEnded");
    expect(starts.map((event) => event.run)).toEqual(
      Array.from({ length: pages }, (_, i) => i + 1)
    );
    for (const event of ends) {
      expect(event.end).toBe("Interrupted");
      expect(event.seq).toBeLessThan(closed.seq);
    }
  }).pipe(Effect.provide(TestClock.layer()));
}

// Vary both the length of the pending restart chain and whether cleanup
// finishes before the deadline. Seed zero is the two-run regression.
for (let seed = 0; seed < 12; seed++) {
  const choose = random(seed);
  const pages = seed === 0 ? 2 : 1 + Math.floor(choose() * 5);
  const late = seed % 2 === 0;
  test(`live restarts on cascade, seed ${seed}, ${pages} runs at ${late ? "deadline" : "cleanup"}`, () =>
    Effect.runPromise(restartDuringClose(pages, late)));
}

test("a sweep forgets keys reached only by the cycle check before a watcher evicts", async () => {
  const { runtime, realm, failures } = host();
  const walked: number[] = [];
  const acquired: number[] = [];
  type Link = Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown, unknown>>;
  class Folder extends Frond.Node(
    {
      name: "Folder",
      key: Frond.Key.structure<{ readonly id: number; readonly depth: number }>(),
      result: Frond.Result.type<number>(),
      dependencies: Frond.Dependencies(({ id, depth }): Readonly<Record<string, Link>> => {
        walked.push(depth);
        return depth === 0 ? {} : { parent: Frond.Dependency.on(Folder, { id, depth: depth - 1 }) };
      }),
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          acquired.push(context.key.depth);
          return yield* Effect.succeed(context.key.id);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}

  // The cycle check walks the whole chain. Evicting on Pending cancels
  // the parent's demand before it can request the rest of the chain.
  const visit = async (id: number) => {
    const depth = 2 + Math.floor(random(id)() * 4);
    const folder = runtime.handle(Folder, { id, depth });
    const detach = Realm.watch(
      realm,
      (read) => read(folder.state)._tag,
      (tag) => {
        if (tag === "Pending") Effect.runFork(folder.evict);
      }
    );
    try {
      expect(await run(Effect.flip(folder.read))).toEqual({
        _tag: "Interrupted",
        reason: "Evicted",
      });
    } finally {
      detach();
    }
  };
  const batch = async () => {
    walked.length = 0;
    for (let id = 0; id < 16; id++) await visit(id);
    await run(turns);
    expect(runtime.inspect()).toEqual([]);
    expect(acquired).toEqual([]);
    // The same seeded paths must be walked in both batches, down to their leaves.
    expect(walked.filter((depth) => depth === 1)).toHaveLength(16);
    expect(walked.filter((depth) => depth === 0)).toHaveLength(16);
  };
  try {
    await batch();
    for (let round = 0; round < 4; round++) {
      await run(turns);
      await new Promise((resolve) => setTimeout(resolve, 1));
      Bun.gc(true);
    }
    // Pass the 64-entry sweep threshold with fresh addresses.
    for (let id = 16; id < 272; id++) runtime.handle(Folder, { id, depth: 2 });
    await batch();
  } finally {
    await run(runtime.stop);
    expect(failures).toEqual([]);
  }
});

// Change the confirmed count beneath an optimistic stage, then let its body
// settle. A recipe that stopped the preview owns the answer and its report; a
// stage whose section already failed is gone, so nothing replays over it.
for (const outcome of [
  "success",
  "failure",
  "failure before replay",
  "failure without replay",
] as const) {
  test(`optimistic replay and body ${outcome}`, async () => {
    const errors: unknown[] = [];
    const received: Frond.Report[] = [];
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(
      Frond.Runtime.start({
        realm,
        closeTimeout: "unbounded",
        reporters: [
          {
            name: "collect",
            receive: (report) =>
              Effect.sync(() => {
                received.push(report);
              }),
          },
        ],
      })
    );
    const staged = open();
    const finish = open();
    const full = new Error("No room");
    let resumed = false;
    class Desk extends Frond.Node(
      { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, 1));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          add: Frond.Operation(
            function* (ctx) {
              yield* Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (read, write) => {
                      const count = read(ctx.result);
                      if (count >= 3) throw full;
                      write(ctx.result, count + 1);
                    });
                    release(staged);
                    yield* Deferred.await(finish);
                    resumed = true;
                    if (outcome !== "success") return yield* Effect.fail("offline");
                  }),
                { optimistic: true }
              );
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    try {
      const desk = runtime.handle(Desk);
      const source = (await run(desk.read)).result;
      const add = Frond.runEffect(desk.operations.add());
      await run(Deferred.await(staged));
      expect(Source.peek(source)).toBe(2);
      if (outcome === "failure before replay") {
        release(finish);
        // The body resumes in the next microtask. Its settle is one job later.
        await Promise.resolve();
        expect(resumed).toBe(true);
      }
      // A stage whose section failed is dropped as it fails, so a write after that replays
      // nothing over it.
      const replay = outcome === "success" || outcome === "failure";
      if (outcome !== "failure without replay") {
        Realm.update(realm, (_read, write) => write(source, 3));
        expect(errors).toEqual(replay ? [full] : []);
        expect(Source.peek(source)).toBe(3);
      }
      release(finish);
      const result = await add;
      expect(Source.peek(source)).toBe(outcome === "failure without replay" ? 1 : 3);
      expect(result).toEqual(
        replay ? { _tag: "Defect", defect: full } : { _tag: "Failure", error: "offline" }
      );
      if (result._tag === "Defect") expect(result.defect).toBe(full);
      const report = Frond.Report.from(result);
      await run(turns);
      expect(received.map((entry) => entry.outcome)).toEqual([replay ? "Defect" : "Failure"]);
      expect(report).toBe(received[0]);
      expect(errors).toEqual(replay ? [full] : []);
    } finally {
      release(finish);
      await run(runtime.stop);
    }
  });
}
