// The test harness: a runtime that fails loudly and runs fakes in place of node classes.
//
// A test runtime is made in the caller's context, so a test that provides `TestClock.layer()`
// moves the runtime's time with `TestClock.adjust`. Its realm throws what it reports, on the stack
// of the write that ran it. Its scheduler's defects are collected, and `stop` dies with all of them
// once every close has ended, so a defect no read saw still fails the test that caused it. A
// realm throw inside a job is one of them: the scheduler reports the job that threw.
//
// A replacement runs a fake class's bodies for an original class. The original stays the
// instance's identity: its handle, its dependents and its `DependencyFailed` name the original,
// and the fake keeps the original's name and key text. A fake declares no dependencies of its own.
//
// A ready fake is a replacement made from a value: its acquire answers what the test makes, and
// it keeps the original's operations, which read the result it made.
//
// A test runtime collects its events from its start, through a sink attached before the first
// job, so `collected` misses none a test causes, and `awaitEvent` answers one that has arrived or
// waits for it. A sink reads after the job that emitted returns, so a test that asserts on an event
// awaits it rather than counting turns.
//
// `settle` waits for the whole runtime instead: until no job is posted and not yet run, and every
// acquire, call, close and workflow run whose start was collected has collected its end. A live
// body runs for its incarnation's life, so it never holds a settle. Since events reach the sink a
// little after the job that emitted them, a settle that sees nothing open lets a few turns pass
// and answers only if nothing moved in them.
import { Realm } from "@frondruntime/sorus-effect";
import { Effect, Scheduler as EffectScheduler } from "effect";
import type { RuntimeEvent } from "../event";
import { makeScheduler, type Scheduler } from "../kernel/scheduler";
import { type Definition, definitionKey, type NodeClass } from "../node";
import type { NodeBase } from "../nodeBase";
import type { Operation } from "../operation";
import type { Report, Reporter } from "../report";
import { type Handle, makeRuntime, nodeAtKey, type Runtime } from "../runtime/runtime";
import type { Timeout } from "../timeout";

/** A class as the harness reads it: its definition, whatever it declared. */
export interface Defined {
  readonly [definitionKey]: Definition<unknown, unknown>;
}

export const replacementKey: unique symbol = Symbol("frond/test-replacement");

/** A fake class standing in for an original, made by `Testing.replace`. */
export interface Replacement {
  readonly [replacementKey]: {
    readonly node: object;
    readonly definition: Definition<unknown, unknown>;
  };
}

export interface TestingOptions {
  /** The classes the runtime replaces, each at most once. */
  readonly replace?: ReadonlyArray<Replacement>;
  /** The runtime's close limit, as `Frond.Runtime.start` takes it; `"unbounded"` when absent. */
  readonly closeTimeout?: Timeout;
}

/**
 * A runtime for one test: `await using` stops it, its realm reads its nodes' state, and its events
 * are collected from its start.
 */
export interface TestRuntime extends Runtime, AsyncDisposable {
  readonly realm: Realm;
  /**
   * The events the runtime emitted, in order, as its collecting sink has read them. At stop the
   * sink is interrupted as every sink is, so the ends of the closes stop runs may be missing.
   */
  readonly collected: ReadonlyArray<RuntimeEvent>;
  /**
   * Answers the first collected event `predicate` accepts, waiting for one when none has arrived
   * yet. It never answers once the runtime has stopped and no such event came.
   */
  readonly awaitEvent: (predicate: (event: RuntimeEvent) => boolean) => Effect.Effect<RuntimeEvent>;
  /**
   * The `report`-class failure reports the runtime delivered, in order, as its collecting reporter
   * has read them; best effort at stop, as for `collected`.
   */
  readonly reported: ReadonlyArray<Report>;
}

// Each test runtime's settle, kept off the runtime's own fields.
const settles = new WeakMap<TestRuntime, Effect.Effect<void>>();

// The turns a settle that sees nothing open waits, each with nothing moving, before it answers:
// enough for the collecting sink to read the events the last jobs emitted.
const quietTurns = 3;

// The work an event opens or closes, by the ids its start and end share; none for live and for
// the events that are not a start or an end.
const workOf = (event: RuntimeEvent): string | undefined => {
  switch (event._tag) {
    case "AcquireStarted":
    case "AcquireEnded":
      return `acquire ${event.instance} ${event.job}`;
    case "CallStarted":
    case "CallEnded":
      return `call ${event.instance} ${event.job}`;
    case "CloseStarted":
    case "CloseEnded":
      return `close ${event.instance} ${event.job}`;
    case "WorkflowStarted":
    case "WorkflowEnded":
      return `workflow ${event.run}`;
    default:
      return undefined;
  }
};

/**
 * Answers once the test runtime has settled: no job waits to run, and every acquire, call, close
 * and workflow run that started has ended. A live body never holds it. It answers at once once the
 * runtime's stop began, and never while work waits on a test clock no one adjusts.
 */
export const settle = (runtime: TestRuntime): Effect.Effect<void> =>
  settles.get(runtime) ??
  Effect.die(new TypeError("frond: settle takes a runtime Testing.start made"));

/** What a ready fake's value is made from: the instance's key, its first params, and the realm. */
export interface ReadyContext<K, P> {
  readonly key: K;
  readonly params: P;
  /** The runtime's realm, which the value's boxes are made in. */
  readonly realm: Realm;
}

/** `true` only when the two types are identical; `any` is the same only as `any`. */
type Same<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/** Each operation's input and output, without the views its body reads. */
type OperationShapes<Ops> = {
  readonly [Name in keyof Ops]: Ops[Name] extends Operation<
    infer _A,
    infer Input,
    infer Output,
    infer _Failure,
    infer _Views,
    infer _K,
    infer _P,
    infer _V
  >
    ? readonly [Input, Output]
    : never;
};

type InstanceOf<Node> = Node extends new () => infer I ? I : never;

// The members a node class declares beyond its base's, which a fake's class must declare too.
type Members<I> = Omit<I, keyof NodeBase>;

/** Why a fake does not fit its original, in the place of the fake's type. */
interface Misfit<Reason extends string> {
  readonly "frond: the fake does not fit the original": Reason;
}

/**
 * `unknown` when the fake fits: the same result, key and params, the same operations with the same
 * inputs and outputs, a refresh exactly when the original has one, and a handle that serves
 * wherever the original's does, so its failures are the same or narrower and it can be marked
 * stale wherever the original can. Its class declares every member the original's declares, since
 * a handle of the original answers the fake's instance.
 */
export type Fits<Original, Fake> =
  Original extends NodeClass<infer A, infer E, infer Ops, infer K, infer P, infer R, infer V>
    ? Fake extends NodeClass<
        infer FakeA,
        infer FakeE,
        infer FakeOps,
        infer FakeK,
        infer FakeP,
        infer FakeR,
        infer FakeV
      >
      ? Same<A, FakeA> extends false
        ? Misfit<"the result differs">
        : Same<K, FakeK> extends false
          ? Misfit<"the key differs">
          : Same<P, FakeP> extends false
            ? Misfit<"the params differ">
            : Same<OperationShapes<Ops>, OperationShapes<FakeOps>> extends false
              ? Misfit<"the operations differ">
              : Same<
                    [R] extends [undefined] ? false : true,
                    [FakeR] extends [undefined] ? false : true
                  > extends false
                ? Misfit<"one refreshes and the other does not">
                : [Handle<FakeA, FakeE, FakeOps, FakeP, FakeR, FakeV>] extends [
                      Handle<A, E, Ops, P, R, V>,
                    ]
                  ? [InstanceOf<Fake>] extends [Members<InstanceOf<Original>>]
                    ? unknown
                    : Misfit<"its class lacks a member the original's declares">
                  : Misfit<"its handle does not serve where the original's does">
      : Misfit<"it is not a node class">
    : Misfit<"the original is not a node class">;

/**
 * The definition a replaced class runs: the fake's bodies under the original's name and key text,
 * so a key names the same instance and a failure names the original.
 */
export const replacing = (node: Defined, fake: Defined): Definition<unknown, unknown> => {
  const original = node[definitionKey];
  return {
    ...fake[definitionKey],
    name: original.name,
    key: original.key,
    constructs: fake as unknown as new () => object,
  };
};

/**
 * Replaces a node class with a fake of the same shape for one test runtime. Throws a `TypeError`
 * when the fake declares dependencies.
 */
export const replace = <Original extends Defined, Fake extends Defined>(
  node: Original,
  fake: Fake & Fits<Original, Fake>
): Replacement => {
  const declared = fake[definitionKey];
  if (declared.dependencies !== undefined) {
    throw new TypeError(
      `frond: the fake ${declared.name} declares dependencies; a fake takes none of its own`
    );
  }
  return { [replacementKey]: { node, definition: replacing(node, fake) } };
};

/**
 * Replaces a node class with a fake that is ready with the value `make` answers, made once per
 * incarnation, so each incarnation has boxes of its own. The fake reads none of the original's
 * dependencies and runs no live body; it keeps the original's operations, run against the value
 * it made, and its refresh, when the original has one, changes nothing. A `make` that throws is a
 * defect of the acquire. It
 * constructs the original's class, whose `this.dependencies` holds no view: a class whose body
 * reads one fails with `NodeConstructionFailed`, and is faked with `replace` instead.
 */
export const ready = <A, E, Ops, K, P, R>(
  node: NodeClass<A, E, Ops, K, P, R>,
  make: (ctx: ReadyContext<K, P>) => A
): Replacement => {
  const original = node[definitionKey];
  const definition: Definition<A, never> = {
    name: original.name,
    key: original.key,
    // The runtime hands the acquire the key and params the original declared, typed as `K` and `P`.
    acquire: (ctx) => Effect.sync(() => make(ctx as unknown as ReadyContext<K, P>)),
    // The fake's acquire fails with nothing, so nothing is left to classify.
    acquireFailures: {},
    operations: original.operations,
    resultValidity: original.resultValidity,
    ...(original.params === undefined ? {} : { params: original.params }),
    ...(original.refresh === undefined
      ? {}
      : { refresh: { body: () => Effect.void, failures: original.refresh.failures } }),
  };
  return { [replacementKey]: { node, definition: definition as Definition<unknown, unknown> } };
};

/**
 * Starts a test runtime in the caller's context. Dies with a `TypeError` when one class is
 * replaced twice.
 */
export const start = (options: TestingOptions = {}): Effect.Effect<TestRuntime> =>
  Effect.gen(function* () {
    const replacements = new Map<object, Definition<unknown, unknown>>();
    for (const replacement of options.replace ?? []) {
      const { node, definition } = replacement[replacementKey];
      if (replacements.has(node)) {
        return yield* Effect.die(
          new TypeError(`frond: node ${definition.name} is replaced more than once`)
        );
      }
      replacements.set(node, definition);
    }
    const realm = Realm.make({
      onError: (error) => {
        throw error;
      },
    });
    const defects: Array<unknown> = [];
    // What a settle reads: the jobs posted and not yet run, the work started and not yet ended,
    // and a count that moves with each of them, waking a settle that waits.
    let posted = 0;
    let moves = 0;
    let stopping = false;
    const open = new Set<string>();
    const waking = new Set<() => void>();
    // It wakes only the settles waiting before it, whatever a woken one does next.
    const moved = (): void => {
      moves += 1;
      const woken = [...waking];
      waking.clear();
      for (const wake of woken) {
        wake();
      }
    };
    const dispatcher = (yield* EffectScheduler.Scheduler).makeDispatcher();
    const made = yield* makeScheduler((error) => {
      defects.push(error);
    });
    const scheduler: Scheduler = {
      ...made,
      post: (label, job, done) => {
        posted += 1;
        moved();
        made.post(label, job, () => {
          posted -= 1;
          moved();
          done?.();
        });
      },
    };
    const collected: Array<RuntimeEvent> = [];
    const waiting = new Set<{
      readonly accepts: (event: RuntimeEvent) => boolean;
      readonly resume: (event: RuntimeEvent) => void;
    }>();
    const collector = {
      name: "frond.testing.collected",
      // A test asserts on every event and a settle pairs each start with its end, so the
      // collecting queue drops none, however far a burst of work runs ahead of it.
      capacity: Number.MAX_SAFE_INTEGER,
      receive: (event: RuntimeEvent) =>
        Effect.sync(() => {
          collected.push(event);
          const work = workOf(event);
          if (work !== undefined && !open.delete(work)) {
            open.add(work);
          }
          moved();
          for (const waiter of waiting) {
            if (waiter.accepts(event)) {
              waiting.delete(waiter);
              waiter.resume(event);
            }
          }
        }),
    };
    const awaitEvent = (predicate: (event: RuntimeEvent) => boolean): Effect.Effect<RuntimeEvent> =>
      Effect.callback<RuntimeEvent>((resume) => {
        const arrived = collected.find(predicate);
        if (arrived !== undefined) {
          resume(Effect.succeed(arrived));
          return;
        }
        const waiter = {
          accepts: predicate,
          resume: (event: RuntimeEvent) => resume(Effect.succeed(event)),
        };
        waiting.add(waiter);
        return Effect.sync(() => {
          waiting.delete(waiter);
        });
      });
    const reported: Array<Report> = [];
    const reporter: Reporter = {
      name: "frond.testing.reported",
      receive: (report) =>
        Effect.sync(() => {
          reported.push(report);
        }),
    };
    const runtime = yield* makeRuntime({
      realm,
      scheduler,
      replacements,
      sinks: [collector],
      reporters: [reporter],
      closeTimeout: options.closeTimeout ?? "unbounded",
    });
    // A defect is reported in a dispatcher task of its own, so one turn lets the last reports in.
    // Each defect fails one stop: a later stop, or the block's end after one, reports only new ones.
    const stop: Effect.Effect<void> = Effect.gen(function* () {
      stopping = true;
      moved();
      yield* runtime.stop;
      yield* Effect.yieldNow;
      const reported = defects.splice(0);
      if (reported.length > 0) {
        return yield* Effect.die(
          new AggregateError(reported, `frond: the scheduler reported ${reported.length} defect(s)`)
        );
      }
    });
    // A settle resumes in a task of its own, never on the stack of the job that moved.
    const nextMove = Effect.callback<void>((resume) => {
      const wake = () => dispatcher.scheduleTask(() => resume(Effect.void), 0);
      waking.add(wake);
      return Effect.sync(() => {
        waking.delete(wake);
      });
    });
    const settled: Effect.Effect<void> = Effect.gen(function* () {
      let quiet = 0;
      while (!stopping && quiet < quietTurns) {
        if (posted > 0 || open.size > 0) {
          quiet = 0;
          yield* nextMove;
        } else {
          const seen = moves;
          yield* Effect.yieldNow;
          quiet = moves === seen ? quiet + 1 : 0;
        }
      }
    });
    const testRuntime: TestRuntime = {
      id: runtime.id,
      handle: runtime.handle,
      stop,
      publish: runtime.publish,
      subscribe: runtime.subscribe,
      events: runtime.events,
      workflow: runtime.workflow,
      inspect: runtime.inspect,
      [nodeAtKey]: runtime[nodeAtKey],
      realm,
      collected,
      awaitEvent,
      reported,
      [Symbol.asyncDispose]: () => Effect.runPromise(stop),
    };
    settles.set(testRuntime, settled);
    return testRuntime;
  });
