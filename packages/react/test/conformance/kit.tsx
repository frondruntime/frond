// The conformance kit: what a scenario is, what a host supplies, the probes a scenario's
// components write the render log with, and the checks run after every scenario.
//
// A scenario knows nothing about a DOM or a native view. It builds ordinary Frond nodes whose
// bodies wait on gates the script releases, mounts a tree of `react` and `@frondruntime/react`
// components through the host, and drives it with steps. Its assertions read three logs, never
// the host's tree: the render log its probes write in the commit phase, the runtime's events and
// reports, and the noise log (what React, the console, or a promise reported as an error).
//
// The checks state what Frond promises an app as something those logs can show. A check that
// fails on React is ours to fix, a Frond bug or a clause asking more than React gives; one that
// holds on React and fails on another renderer is that renderer breaking the scenario's clause.
import { Frond } from "@frondruntime/core";
import { type Computed, Realm, Source } from "@frondruntime/sorus";
import { graphOf } from "@frondruntime/sorus/internal";
import { Deferred, Effect, Exit } from "effect";
import {
  Component,
  createContext,
  type ReactNode,
  StrictMode,
  Suspense,
  useContext,
  useLayoutEffect,
} from "react";
import { FrondProvider, handleOf } from "../../src/index";
import type { ClauseId } from "./contract";

/** A React feature a scenario may need beyond those every Frond host must offer. */
export type Capability =
  | "transition"
  | "deferredValue"
  | "activity"
  | "actionState"
  | "optimistic"
  | "strictMode"
  | "multipleRoots"
  /** The renderer yields inside a long render, so a write can land between a render and its commit. */
  | "timeSlicing";

/** A root the host made, with the tree it renders. */
export interface HostRoot {
  readonly render: (tree: ReactNode) => Promise<void>;
  readonly unmount: () => Promise<void>;
  /** The text a user sees, for a failure message only: checks read the logs. */
  readonly text: () => string;
}

/** What one host gives the kit: its renderer, its primitives, and how work is driven on it. */
export interface Host {
  /** The host's name in a report, such as `T0 react-dom on happy-dom`. */
  readonly name: string;
  /** The renderer and its version, as the report prints them. */
  readonly renderer: string;
  readonly offers: ReadonlySet<Capability>;
  /** A text leaf and a container, the two primitives a scenario's tree uses. */
  readonly Text: (props: { readonly children?: ReactNode }) => ReactNode;
  readonly View: (props: { readonly children?: ReactNode }) => ReactNode;
  /**
   * Makes a root. `noise` receives what the renderer reports as uncaught or recoverable; a
   * caught error reaches the scenario's boundary and is not noise.
   */
  readonly createRoot: (noise: (kind: string, error: unknown) => void) => HostRoot;
  /**
   * Runs `change`, then lets the work it started run: React's `act` on a test host, real tasks
   * on a real one.
   */
  readonly step: (change: () => void | Promise<void>) => Promise<void>;
  /**
   * How long the logs must stay still before a step counts as settled, in ms. 0 on a host whose
   * `step` flushes all work; on a real one, longer than React's 300 ms throttle on revealing
   * content after a fallback.
   */
  readonly quietMs: number;
  /** Waits `ms` of the host's real time, letting work run meanwhile. */
  readonly wait: (ms: number) => Promise<void>;
}

/** One conformance scenario: the clause it exists to prove, what it needs, and its script. */
export interface Scenario {
  readonly id: string;
  readonly clauses: ReadonlyArray<ClauseId>;
  readonly title: string;
  readonly needs?: ReadonlyArray<Capability>;
  readonly run: (trial: Trial) => Promise<void>;
}

/** One check the kit runs after every scenario. */
export interface Invariant {
  readonly id: string;
  readonly states: string;
}

export const invariants: ReadonlyArray<Invariant> = [
  { id: "V1", states: "One acquire per incarnation, however many components and renders asked" },
  {
    id: "V2",
    states:
      "A commit shows the store: every probe shows, at its commit, what the handle holds then, and " +
      "no probe is left showing an older snapshot once a commit ends",
  },
  {
    id: "V6",
    states:
      "The view settles to the handle: once nothing is in flight, every mounted probe shows it",
  },
  {
    id: "V7",
    states: "Work is accounted: once every gate is released, each acquire and call ended",
  },
  {
    id: "V10",
    states:
      "A failure stands: what a boundary catches for a Failed or Defect node answers `handleOf` " +
      "and `Frond.Report.from`",
  },
  {
    id: "V11",
    states: "Unmount leaks nothing: once the tree is unmounted no handle a probe read is observed",
  },
  {
    id: "V12",
    states: "Nothing is logged: no console.error, uncaught error, or unhandled rejection",
  },
];

/** A check that failed, by the invariant's id or `expect` for the scenario's own assertion. */
export interface Failure {
  readonly check: string;
  readonly message: string;
}

export interface ScenarioResult {
  readonly id: string;
  readonly clauses: ReadonlyArray<ClauseId>;
  readonly title: string;
  readonly status: "holds" | "breaks" | "skipped";
  /** The capabilities the host lacks, for a skipped scenario. */
  readonly missing: ReadonlyArray<Capability>;
  readonly failures: ReadonlyArray<Failure>;
  readonly stats: {
    readonly commits: number;
    readonly renders: number;
    readonly events: number;
    /** End-of-commit checks run, and those skipped because a write came before they could run. */
    readonly commitChecks: number;
    readonly commitChecksSkipped: number;
  };
}

/** One value a probe shows, and how to read the same thing from the store at commit. */
export interface Shown {
  readonly label: string;
  readonly source: Computed<unknown>;
  readonly shown: unknown;
  readonly project: (current: unknown) => unknown;
}

const notReady: unique symbol = Symbol("not Ready");

type StateSource = { readonly state: Computed<Frond.State<unknown, unknown>> };

/** The value `useNode` returned, against the handle's `Ready` value. */
export const nodeValue = (handle: StateSource, value: unknown): Shown => ({
  label: "value",
  source: handle.state,
  shown: value,
  project: (state) => {
    const current = state as Frond.State<unknown, unknown>;
    // `useNode` answers the node instance; a scenario shows the result it holds.
    return current._tag === "Ready"
      ? (current.value as { readonly result: unknown }).result
      : notReady;
  },
});

/** The state `useNodeRead` returned, against the handle's state. */
export const nodeState = (handle: StateSource, state: Frond.State<unknown, unknown>): Shown => ({
  label: "state",
  source: handle.state,
  shown: state,
  project: (current) => current,
});

/** A value read from any observable, such as a box in a node's result, `busy` or `landedAt`. */
export const sourceValue = <V,>(label: string, source: Computed<V>, value: V): Shown => ({
  label,
  source: source as Computed<unknown>,
  shown: value,
  project: (current) => current,
});

/** A row of the render log, written in the commit phase. */
export interface CommitRow {
  readonly probe: string;
  readonly commit: number;
  readonly shown: ReadonlyArray<Shown>;
}

export interface Caught {
  readonly boundary: string;
  readonly error: unknown;
  /** The outcome `Frond.Outcome.getOrThrow` put on the error, when it threw it. */
  readonly outcome: unknown;
  readonly handle: unknown;
  readonly report: unknown;
}

const describe = (value: unknown): string => {
  if (value === notReady) {
    return "not Ready";
  }
  if (typeof value === "object" && value !== null && "_tag" in value) {
    const tagged = value as { readonly _tag: string; readonly value?: unknown };
    return tagged._tag === "Ready" ? `Ready(${describe(tagged.value)})` : tagged._tag;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

/** The logs of one trial, and the checks that run as they are written. */
export class Recorder {
  readonly rows: Array<CommitRow> = [];
  readonly renders = new Map<string, number>();
  readonly live = new Map<string, CommitRow>();
  readonly sources = new Set<Computed<unknown>>();
  readonly events: Array<Frond.RuntimeEvent> = [];
  readonly reports: Array<Frond.Report> = [];
  readonly noise: Array<{ readonly kind: string; readonly error: unknown }> = [];
  readonly caught: Array<Caught> = [];
  readonly fallbacks = new Map<string, number>();
  readonly resets = new Map<string, () => void>();
  readonly failures: Array<Failure> = [];
  commits = 0;
  commitChecks = 0;
  commitChecksSkipped = 0;
  private commitOpen = false;

  constructor(private readonly realm: Realm) {}

  private clock(): number {
    return (graphOf(this.realm) as unknown as { readonly clock: number }).clock;
  }

  fail(check: string, message: string): void {
    this.failures.push({ check, message });
  }

  rendered(probe: string): void {
    this.renders.set(probe, (this.renders.get(probe) ?? 0) + 1);
  }

  /** A probe's commit: what it shows must be what the store holds now. */
  committed(probe: string, shown: ReadonlyArray<Shown>): void {
    if (!this.commitOpen) {
      // Every layout effect of one commit runs in one synchronous pass, so a probe's row joins
      // the commit that the first row of this pass opened.
      this.commitOpen = true;
      this.commits += 1;
      const clock = this.clock();
      queueMicrotask(() => {
        this.commitOpen = false;
        this.endOfCommit(clock);
      });
    }
    const row: CommitRow = { probe, commit: this.commits, shown };
    this.rows.push(row);
    this.live.set(probe, row);
    for (const entry of shown) {
      this.sources.add(entry.source);
      const current = entry.project(Source.peek(entry.source));
      if (!Object.is(current, entry.shown)) {
        this.fail(
          "V2",
          `commit ${row.commit}: ${probe} shows ${entry.label} ${describe(entry.shown)} while the ` +
            `store holds ${describe(current)}`
        );
      }
    }
  }

  cleanedUp(probe: string): void {
    this.live.delete(probe);
  }

  /**
   * Once a commit ends, before any write, every mounted probe shows the store: a probe the commit
   * did not render again must not be left on an older snapshot beside one that shows the new.
   */
  private endOfCommit(clock: number): void {
    if (this.clock() !== clock) {
      this.commitChecksSkipped += 1;
      return;
    }
    this.commitChecks += 1;
    this.compareLive("V2", `end of commit ${this.commits}`);
  }

  compareLive(check: string, when: string): void {
    for (const row of this.live.values()) {
      for (const entry of row.shown) {
        const current = entry.project(Source.peek(entry.source));
        if (!Object.is(current, entry.shown)) {
          this.fail(
            check,
            `${when}: ${row.probe} still shows ${entry.label} ${describe(entry.shown)} while the ` +
              `store holds ${describe(current)}`
          );
        }
      }
    }
  }
}

const RecorderContext = createContext<Recorder | undefined>(undefined);

const useRecorder = (): Recorder => {
  const recorder = useContext(RecorderContext);
  if (recorder === undefined) {
    throw new Error("a probe renders only inside a tree the trial mounted");
  }
  return recorder;
};

/**
 * Writes the render log for one component: a render row on every render, kept or not, and a
 * commit row in the commit phase, compared with the store at that moment. `probe` names one
 * mounted component.
 */
export const useProbe = (probe: string, shown: ReadonlyArray<Shown>): void => {
  const recorder = useRecorder();
  recorder.rendered(probe);
  useLayoutEffect(() => {
    recorder.committed(probe, shown);
    return () => recorder.cleanedUp(probe);
  });
};

/** A Suspense fallback that counts the commits it was shown in. */
export const Fallback = ({ name }: { readonly name: string }): ReactNode => {
  const recorder = useRecorder();
  useLayoutEffect(() => {
    recorder.fallbacks.set(name, (recorder.fallbacks.get(name) ?? 0) + 1);
  });
  return null;
};

interface BoundaryProps {
  readonly name: string;
  readonly children?: ReactNode;
}

/** An error boundary that logs what it caught, and that the script can reset. */
export class ProbeBoundary extends Component<BoundaryProps, { readonly failed: boolean }> {
  static override contextType = RecorderContext;
  declare context: Recorder | undefined;
  override state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override componentDidMount(): void {
    this.context?.resets.set(this.props.name, () => this.setState({ failed: false }));
  }

  override componentWillUnmount(): void {
    this.context?.resets.delete(this.props.name);
  }

  override componentDidCatch(error: unknown): void {
    const outcome = error instanceof Error && "outcome" in error ? error.outcome : undefined;
    this.context?.caught.push({
      boundary: this.props.name,
      error,
      outcome,
      handle: handleOf(error),
      report: Frond.Report.from(error),
    });
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export type Gate = Deferred.Deferred<void>;

/** The scenario's view of one trial: the host, the runtime, the logs, and the script's steps. */
export class Trial {
  readonly realm = Realm.make();
  readonly recorder = new Recorder(this.realm);
  readonly runtime: Frond.Runtime;
  private readonly roots: Array<HostRoot> = [];
  private readonly gates: Array<Gate> = [];

  constructor(readonly host: Host) {
    const recorder = this.recorder;
    this.runtime = Effect.runSync(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: this.realm,
        sinks: [
          {
            name: "conformance",
            capacity: 100_000,
            receive: (event) => Effect.sync(() => recorder.events.push(event)),
          },
        ],
        reporters: [
          {
            name: "conformance",
            expected: true,
            receive: (report) => Effect.sync(() => recorder.reports.push(report)),
          },
        ],
      })
    );
  }

  get Text() {
    return this.host.Text;
  }

  get View() {
    return this.host.View;
  }

  /** A gate a node body waits on with `Deferred.await`, until the script releases or fails it. */
  gate(): Gate {
    const gate = Deferred.makeUnsafe<void>();
    this.gates.push(gate);
    return gate;
  }

  release(gate: Gate): Promise<void> {
    return this.step(() => {
      Deferred.doneUnsafe(gate, Exit.void);
    });
  }

  /** Whether every gate the trial made was released or failed. */
  gatesDone(): boolean {
    return this.gates.every((gate) => Effect.runSync(Deferred.isDone(gate)));
  }

  /**
   * Mounts `tree` in a root of its own, under the provider, a probe boundary named `root`, and a
   * Suspense whose fallback is named `root`.
   */
  async mount(
    tree: ReactNode,
    options: { readonly strict?: boolean; readonly runtime?: Frond.Runtime } = {}
  ): Promise<HostRoot & { readonly rerender: (next: ReactNode) => Promise<void> }> {
    const root = this.host.createRoot((kind, error) => this.recorder.noise.push({ kind, error }));
    this.roots.push(root);
    const wrap = (content: ReactNode, runtime: Frond.Runtime): ReactNode => {
      const inner = (
        <RecorderContext value={this.recorder}>
          <FrondProvider runtime={runtime}>
            <ProbeBoundary name="root">
              <Suspense fallback={<Fallback name="root" />}>{content}</Suspense>
            </ProbeBoundary>
          </FrondProvider>
        </RecorderContext>
      );
      return options.strict === true ? <StrictMode>{inner}</StrictMode> : inner;
    };
    await this.host.step(() => root.render(wrap(tree, options.runtime ?? this.runtime)));
    await this.settle();
    return {
      ...root,
      rerender: async (next) => {
        await this.host.step(() => root.render(wrap(next, options.runtime ?? this.runtime)));
        await this.settle();
      },
    };
  }

  /** Runs `change`, then lets everything it started run until the logs stop moving. */
  async step(change: () => void | Promise<void>): Promise<void> {
    await this.host.step(change);
    await this.settle();
  }

  /** Runs an Effect to its end inside a step, answering its exit. */
  async run<A, E>(effect: Effect.Effect<A, E>): Promise<Exit.Exit<A, E>> {
    let exit: Exit.Exit<A, E> | undefined;
    await this.step(async () => {
      exit = await Effect.runPromiseExit(effect);
    });
    if (exit === undefined) {
      throw new Error("the effect did not end inside its step");
    }
    return exit;
  }

  /** Starts an Effect inside a step, without waiting on it. */
  fork<A, E>(effect: Effect.Effect<A, E>): Promise<void> {
    return this.step(() => {
      Effect.runFork(effect);
    });
  }

  /** Lets work run until the render log and the event log stop moving. */
  async settle(): Promise<void> {
    const size = () =>
      this.recorder.rows.length +
      this.recorder.events.length +
      [...this.recorder.renders.values()].reduce((sum, count) => sum + count, 0);
    let quiet = 0;
    let last = size();
    let stillSince = performance.now();
    const until = stillSince + 10_000;
    while (performance.now() < until) {
      await this.host.step(() => undefined);
      const now = size();
      if (now === last) {
        quiet += 1;
      } else {
        quiet = 0;
        stillSince = performance.now();
      }
      last = now;
      if (quiet >= 2 && performance.now() - stillSince >= this.host.quietMs) {
        return;
      }
    }
  }

  async wait(ms: number): Promise<void> {
    // `act` answers a thenable whose `then` returns nothing, so it is awaited, never chained.
    await this.host.wait(ms);
    await this.settle();
  }

  /** Resets the probe boundary named `name`. */
  reset(name: string): Promise<void> {
    return this.step(() => {
      const reset = this.recorder.resets.get(name);
      if (reset === undefined) {
        throw new Error(`no boundary named ${name} is mounted`);
      }
      reset();
    });
  }

  /** How many acquires of the node named `node` started. */
  acquires(node: string): number {
    return this.recorder.events.filter(
      (event) => event._tag === "AcquireStarted" && event.node === node
    ).length;
  }

  /** How many calls of the node named `node` started, of the call named `call` when given. */
  calls(node: string, call?: string): number {
    return this.recorder.events.filter(
      (event) =>
        event._tag === "CallStarted" &&
        event.node === node &&
        (call === undefined || event.call === call)
    ).length;
  }

  /** How many commits showed the fallback named `name`. */
  fallbackCommits(name = "root"): number {
    return this.recorder.fallbacks.get(name) ?? 0;
  }

  /** What each commit of `probe` showed, as the values of its first entry. */
  shownBy(probe: string): ReadonlyArray<unknown> {
    return this.recorder.rows
      .filter((row) => row.probe === probe)
      .map((row) => row.shown[0]?.shown);
  }

  /** What `probe` showed, each change once: how many commits show a value is React's to decide. */
  changesOf(probe: string): ReadonlyArray<unknown> {
    return this.shownBy(probe).filter(
      (value, index, all) => index === 0 || !Object.is(all[index - 1], value)
    );
  }

  /** Whether `probe` is mounted and committed now. */
  showing(probe: string): unknown {
    return this.recorder.live.get(probe)?.shown[0]?.shown;
  }

  /** The result of a node that is `Ready` now; throws otherwise. */
  valueOf<A>(handle: {
    readonly state: Computed<Frond.State<{ readonly result: A }, unknown>>;
  }): A {
    const state = Source.peek(handle.state);
    if (state._tag !== "Ready") {
      throw new CheckFailed(`expected a Ready node, found it ${state._tag}`);
    }
    return state.value.result;
  }

  /** The scenario's own assertion: `actual` deep-equals `expected`, compared as JSON. */
  check(label: string, actual: unknown, expected: unknown): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
      throw new CheckFailed(`${label}: expected ${e}, got ${a}`);
    }
  }

  /** Unmounts every root, checks nothing stays observed, then stops the runtime. */
  async teardown(): Promise<void> {
    for (const root of this.roots.splice(0)) {
      await this.host.step(() => root.unmount());
    }
    await this.settle();
    for (const source of this.recorder.sources) {
      const observers = Source.inspect(source).observers;
      if (observers !== 0) {
        this.recorder.fail(
          "V11",
          `after unmount, ${Source.inspect(source).name ?? "a source a probe read"} has ${observers} observers`
        );
      }
    }
    await this.host.step(() => Effect.runPromise(this.runtime.stop));
  }
}

class CheckFailed extends Error {}

const consoleError = console.error;

/** The checks that read the event and boundary logs, run once the scenario's script is done. */
const finalChecks = (trial: Trial): void => {
  const { recorder } = trial;
  const acquires = new Map<string, number>();
  for (const event of recorder.events) {
    if (event._tag === "AcquireStarted") {
      const at = `${event.node}#${event.instance}/${event.incarnation}`;
      acquires.set(at, (acquires.get(at) ?? 0) + 1);
    }
  }
  for (const [at, count] of acquires) {
    if (count > 1) {
      recorder.fail("V1", `${at} started ${count} acquires`);
    }
  }
  if (trial.gatesDone()) {
    const open = new Map<string, string>();
    for (const event of recorder.events) {
      const at = `${event._tag.replace(/Started|Ended/, "")} ${"node" in event ? event.node : ""}#${
        "instance" in event ? event.instance : ""
      } job ${"job" in event ? event.job : ""}`;
      if (event._tag === "AcquireStarted" || event._tag === "CallStarted") {
        open.set(at, at);
      } else if (event._tag === "AcquireEnded" || event._tag === "CallEnded") {
        open.delete(at);
      }
    }
    for (const at of open.keys()) {
      recorder.fail("V7", `${at} started and never ended`);
    }
  }
  for (const caught of recorder.caught) {
    const tag = (caught.outcome as { readonly _tag?: string } | undefined)?._tag;
    if (tag === "Failure" || tag === "Defect") {
      if (caught.handle === undefined) {
        recorder.fail("V10", `${caught.boundary} caught a ${tag} that handleOf does not answer`);
      }
      if (caught.report === undefined) {
        recorder.fail(
          "V10",
          `${caught.boundary} caught a ${tag} that Frond.Report.from does not answer`
        );
      }
    }
  }
};

/** Runs one scenario on one host, with every check. */
export const runScenario = async (host: Host, scenario: Scenario): Promise<ScenarioResult> => {
  const missing = (scenario.needs ?? []).filter((need) => !host.offers.has(need));
  const base = { id: scenario.id, clauses: scenario.clauses, title: scenario.title, missing };
  if (missing.length > 0) {
    return {
      ...base,
      status: "skipped",
      failures: [],
      stats: { commits: 0, renders: 0, events: 0, commitChecks: 0, commitChecksSkipped: 0 },
    };
  }
  const trial = new Trial(host);
  const { recorder } = trial;
  console.error = (...args: Array<unknown>) => {
    recorder.noise.push({
      kind: "console.error",
      error: args.map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : arg)),
    });
  };
  const rejected = (reason: unknown) => {
    recorder.noise.push({ kind: "unhandled rejection", error: reason });
  };
  const processLike = (globalThis as { process?: NodeJS.Process }).process;
  processLike?.on?.("unhandledRejection", rejected);
  // A browser reports one as an event instead.
  const rejectedEvent = (event: Event) => rejected((event as PromiseRejectionEvent).reason);
  globalThis.addEventListener?.("unhandledrejection", rejectedEvent);
  try {
    await scenario.run(trial);
    await trial.settle();
    recorder.compareLive("V6", "after the last step");
    finalChecks(trial);
  } catch (error) {
    recorder.fail(
      "expect",
      error instanceof CheckFailed ? error.message : `the script threw: ${String(error)}`
    );
  } finally {
    try {
      await trial.teardown();
    } catch (error) {
      recorder.fail("expect", `teardown threw: ${String(error)}`);
    }
    processLike?.off?.("unhandledRejection", rejected);
    globalThis.removeEventListener?.("unhandledrejection", rejectedEvent);
    console.error = consoleError;
  }
  for (const entry of recorder.noise) {
    recorder.fail("V12", `${entry.kind}: ${describe(entry.error).slice(0, 300)}`);
  }
  return {
    ...base,
    status: recorder.failures.length === 0 ? "holds" : "breaks",
    failures: recorder.failures,
    stats: {
      commits: recorder.commits,
      renders: [...recorder.renders.values()].reduce((sum, count) => sum + count, 0),
      events: recorder.events.length,
      commitChecks: recorder.commitChecks,
      commitChecksSkipped: recorder.commitChecksSkipped,
    },
  };
};
