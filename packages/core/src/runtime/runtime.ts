// The runtime: one realm, one scheduler, and one record per node class and key, made on first use.
// Two keys name the same record when their canonical forms are equal; a node without a key has one.
// A handle is a view of its key's record: taking one makes no instance. The first use of a member
// that needs the instance, its state included, makes it, once, and the record keeps it for good;
// only a read, a call or a refresh acquires, so a state reads `Idle` until then. A record is resident while
// its instance's cell is not `Empty`, and the runtime holds it then; an evict that brings the cell
// back to `Empty` with nothing waiting puts it at rest, with its key's first params and nothing of
// the life before, and the runtime holds it no longer. A record at rest that nobody holds is
// collected, and a later use of its key makes a new one; one still held answers its key again, and
// its next read acquires a new incarnation. An incarnation is named by its node, its key text and
// its number, which the runtime's one job count hands out, so no two incarnations in a runtime
// share one. The first act of `stop` posts every instance's dispose and interrupts its unstarted
// acquire, in one synchronous act: from then on a read or an evict answers before it reaches the
// kernel, and a read already posted meets its instance's dispose and answers `Stopped`.
// An operation called after `stop` began answers `Stopped` the same way, unless its input is not
// plain data: that dies with its `TypeError`, as it would before `stop`. An input its schema
// refuses answers `Stopped` all the same, as a workflow run's does.
// `stop` then waits for each dispose and for every close in the runtime's one set of close fibers.
// Each close runs in a fiber of its own, so the closes of different nodes run concurrently, in no
// promised order, but a dependency's close waits for its dependents'.
//
// A node's dependencies are resolved in each acquire's fiber, before its body: the declaration is
// evaluated with the instance's key, a cycle through it dies with `DependencyCycle` before any body
// on the path runs, a key that is not plain data dies with its `TypeError`, and each dependency's
// instance is made on first use, as a handle's is. A cycle is a class met again with the same key,
// so a keyed node may read another key of its own class.
//
// A node's first params are read from its key when its instance is made, so first params that are
// not plain data throw their `TypeError` from `handle`. A handle has a `refresh` only when its node
// declares one; a refresh called after `stop` began answers `Stopped` as an operation does, and its
// params that are not plain data, or any params handed to a node that declares none, die with their
// `TypeError` first.
//
// The runtime's channels are shared by every node and the host. The first act of `stop` turns
// publish into a no-op, before any dispose is posted, and ends every subscription from a fiber of
// its own; `stop` waits on no consumer.
//
// A workflow's run belongs to the runtime, one at a time; `workflows.ts` says how. The first act of
// `stop` turns every later run into `Stopped`, and the shutdown interrupts every run and waits for
// it before it waits for the closes.
//
// The runtime's events ride a channel of their own, read by `events` and by the sinks it was
// started with, each sink attached before the first job. They outlast the app's channels: `stop`
// stops them last, once every close has ended, so every end its closes emit reaches every reader,
// then ends each stream and each sink's queue, and waits on no consumer here either.
//
// `inspect` reads every resident record's instance, in the order each left rest, from what the
// runtime already keeps, and answers none once `stop` began, since every instance is then being
// disposed.
import { Box, Computed, type Realm } from "@frondruntime/sorus-effect";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  type Stream,
  Tracer,
} from "effect";
import type { Publish, Subscribe } from "../channel";
import { type Dependencies, DependencyCycle } from "../dependency";
import type { RuntimeEvent, Sink } from "../event";
import { makeScheduler, type Scheduler } from "../kernel/scheduler";
import { type Canonical, canonicalOf, type ExactKeyArguments, keyText, noValue } from "../key";
import { type Definition, definitionKey, type NodeClass, type NoOperations } from "../node";
import type { Operation, Shaped } from "../operation";
import type { RefreshCall, RefreshFailureOf, RefreshState } from "../refresh";
import type { Reporter } from "../report";
import { type CloseLimit, closeLimitOf, type Timeout, unbounded } from "../timeout";
import {
  current,
  type ErasedValidity,
  type Validity,
  type ValidityPolicy,
  type ValidityState,
} from "../validity";
import type { Workflow } from "../workflow";
import type { ReadError } from "./answer";
import { makeChannels } from "./channels";
import { makeEvents } from "./events";
import { type Inspection, inspect } from "./inspection";
import { type Instance, newInstance, type ResolvedDependency } from "./instance";
import { settled } from "./instanceState";
import { currentLane, offOwnLaneRequest } from "./ownLane";
import { idle, type Projection } from "./projection";
import { takingParams } from "./refreshRouting";
import { makeReports } from "./reports";
import { type Request, requestOn } from "./request";
import { retryTargets } from "./retry";
import { mintRuntimeId, spansOf, whereOf, withCallerSpan, workflowSpansOf } from "./spans";
import { takingInput } from "./takingPlain";
import { makeWorkflows } from "./workflows";

/**
 * A node's operations as a consumer calls them: each takes its input, which may be left out when it
 * may be `undefined`, and answers its output, or the operation's failure, or `E`, the node's own
 * failure, which a call on a failed node answers.
 */
export type Calls<Ops, E = unknown> = {
  readonly [Name in keyof Ops]: Shaped<Ops[Name]> extends Operation<
    infer _A,
    infer Input,
    infer Output,
    infer Failure,
    infer _Views,
    infer _K,
    infer _P,
    infer _V
  >
    ? (
        ...input: undefined extends Input ? [input?: Input] : [input: Input]
      ) => Effect.Effect<Output, ReadError<Failure | E>>
    : never;
};

/**
 * One instance of a node class in one runtime, as a consumer holds it, typed by its value, its
 * failure, its operations, its params, and its refresh. It has a `refresh` only when its node
 * declares one; a refresh answers the refresh's failure or, when it acquires, the node's.
 */
export type Handle<
  A,
  E = unknown,
  Ops = NoOperations,
  P = undefined,
  R = undefined,
  V extends ValidityPolicy = "static",
> = HandleFields<A, E, Ops, P, RefreshFailureOf<R>> & {
  /**
   * The node's validity: its state, a Sorus computed that reads `Current` while the handle holds
   * no instance, and, on a node whose policy is not `static`, `invalidate`, which reaches only an
   * instance there is, as an evict does.
   */
  readonly validity: Validity<V>;
} & ([R] extends [undefined]
    ? unknown
    : { readonly refresh: RefreshCall<P, RefreshFailureOf<R> | E> });

/**
 * What every handle holds, whether or not its node declares a refresh, typed by its value, its
 * failure, its operations, its params, and its refresh's failure.
 */
export interface HandleFields<A, E, Ops, P, RefreshFailure> {
  /** The committed state, a Sorus computed: read it in a place of the runtime's realm. */
  readonly state: Computed<Projection<A, E>>;
  /** Answers the value once the node is `Ready`, starting an acquire when it is `Idle`. */
  readonly read: Effect.Effect<A, ReadError<E>>;
  /**
   * Ends the node's incarnation: its readers answer `Evicted`, and the next read acquires again.
   * Answers once the evict has been stepped, without waiting for the close it orders.
   */
  readonly evict: Effect.Effect<void>;
  /**
   * Starts a new attempt of a failed node. A node that failed with `DependencyFailed` restarts
   * its deepest failed dependencies instead, whose cascade returns it to `Idle`, so its next read
   * acquires the chain again. Does nothing to a node that has not failed, or once `stop` began.
   * Answers once the retry has been stepped, without waiting for the attempt it starts.
   */
  readonly retry: Effect.Effect<void>;
  /**
   * Calls one of the node's operations. A call on an `Idle` node acquires first; a call on a
   * failed node answers the failure; an evict or the runtime's stop ends a running body.
   */
  readonly operations: Calls<Ops, E>;
  /**
   * The node's params, a Sorus computed: those of the value it holds, or else those its next
   * acquire fetches with. `undefined` for a node that declares none.
   */
  readonly params: Computed<P>;
  /**
   * The params the node aims at, a Sorus computed: those of the newest refresh in flight, or else
   * the node's own `params`. A refresh handed a function counts once its turn has computed them.
   * Read it, not `params`, to build the next refresh's params while one is still on its way.
   */
  readonly aimedParams: Computed<P>;
  /** Where the node's refreshes stand, a Sorus computed, holding the last refresh's failure. */
  readonly refreshState: Computed<RefreshState<RefreshFailure>>;
  /**
   * Whether work is in flight on the node, a Sorus computed: true through an acquire, from a
   * call's or a refresh's admission to its settle, and while readers wait through a close.
   */
  readonly busy: Computed<boolean>;
  /**
   * When the value the node holds last landed, in epoch milliseconds from the runtime's Effect
   * `Clock`, a Sorus computed: moved by the acquire that committed it and by each refresh that
   * landed, each stamp later than the one before; `undefined` while the node holds no value.
   */
  readonly landedAt: Computed<number | undefined>;
  /**
   * How many times the node's value or part of it has landed, a Sorus computed: moved by the
   * acquire that committed a value, by each refresh that landed, and by each Journal stage an
   * operation landed; 0 before any. A body reads it as it starts as `ctx.revision`, so work made
   * against `peek(handle.revision)` can be refused once the node has moved past it. It never goes
   * back, an evict included. A direct Sorus write to the result's boxes does not move it.
   */
  readonly revision: Computed<number>;
}

/** A handle as the runtime keeps it, whatever its node declared. */
type AnyHandle = HandleFields<unknown, unknown, unknown, unknown, unknown> & {
  readonly validity: ErasedValidity;
  readonly refresh?: (params?: unknown) => Effect.Effect<void, ReadError>;
};

/**
 * The key of a runtime's own answer to which node class made an instance, read through
 * `nodeAt` in `@frondruntime/core/adapter`, so the runtime's public surface stays as it is.
 */
export const nodeAtKey: unique symbol = Symbol("frond/node-at");

/**
 * A runtime is `AsyncDisposable`: `await using runtime = await Effect.runPromise(Frond.Runtime.start(...))`
 * runs `stop` when the scope ends. The realm stays the host's to dispose.
 */
export interface Runtime extends AsyncDisposable {
  /**
   * The runtime's id, `runtime_<n>_<6 hex>`: `n` counts the runtimes this process started, from
   * 1, and the hex is random. It tells runtimes apart on every span their work opens.
   */
  readonly id: string;
  /**
   * The handle of a node class's instance at a key: an address, the class and key, which makes no
   * instance. Its first read, call or refresh makes the key's instance, and its state reads
   * whichever instance the key has, `Idle` while it has none, across evicts. Every call with an
   * equal key answers the same handle while someone holds it. A node without a key takes none.
   * Throws a `TypeError` when the key is not plain data.
   */
  readonly handle: <
    A,
    E,
    Ops,
    K,
    P,
    R,
    V extends ValidityPolicy,
    I extends object,
    G extends K = K,
  >(
    node: NodeClass<A, E, Ops, K, P, R, V> & (new () => I),
    ...key: ExactKeyArguments<K, G>
  ) => Handle<I, E, Ops, P, R, V>;
  /**
   * Stops the runtime: every node's readers and every later read answer `Stopped`. Answers once
   * every close has ended.
   */
  readonly stop: Effect.Effect<void>;
  /**
   * Publishes a value on a channel to every subscriber it has now. Never throws; a no-op once
   * `stop` began.
   */
  readonly publish: Publish;
  /**
   * Subscribes to a channel while the stream runs: it receives from the moment the run starts until
   * the run ends or `stop` begins, then completes once it has handed on what it received. Throws a
   * `RangeError` when the capacity is not a whole number of at least 1.
   */
  readonly subscribe: Subscribe;
  /**
   * The runtime's events while the stream runs: it receives from the moment the run starts until
   * the run ends or `stop` has closed every node, then completes once it has handed on what it
   * received. Its queue holds 1024 events and drops its oldest once full; a gap in `seq` shows it.
   * A run that starts while work is under way may see that work's end without its start.
   */
  readonly events: Stream.Stream<RuntimeEvent>;
  /**
   * Runs a workflow with its input in the runtime, or joins its run in flight or queued with an
   * equal input, and answers its program's value or failure; any other run queues. The input is
   * compared as an operation's is: plain data by its content, anything else by identity. The run
   * belongs to the runtime: a caller that leaves ends only its own wait. Answers `Stopped` once
   * `stop` began, and dies when called from inside a run of this runtime, which would wait on it
   * for good. Its failure is the program's and, for any program, `Stopped` or a `Defect`.
   */
  readonly workflow: <A, F extends ReadError, I>(
    workflow: Workflow<A, F, I>,
    // The workflow alone fixes the input's type: inferred from the input too, a literal there widens.
    ...input: undefined extends I ? [input?: NoInfer<I>] : [input: NoInfer<I>]
  ) => Effect.Effect<A, F | ReadError<never>>;
  /**
   * Every instance not at rest, in the order it last left rest, as it stands now: its node, key,
   * incarnation, state, params, refresh state, the call it runs, whether its live body runs, and
   * the instances its current incarnation is linked to; an `Idle` instance is not listed. Unlike an event, an entry holds the
   * application's values as they are. Runs no author code and never throws; none once `stop`
   * began.
   */
  readonly inspect: () => Inspection;
  /** The node class this runtime knows under `name`; `undefined` for none. */
  readonly [nodeAtKey]: (name: string) => unknown;
}

export const replacementKey: unique symbol = Symbol("frond/replacement");

/**
 * A fake class standing in for an original, made by `Frond.Runtime.replace`, or for a test by
 * `Testing.ready` from `@frondruntime/core/testing`.
 */
export interface Replacement {
  readonly [replacementKey]: {
    readonly node: object;
    readonly definition: Definition<unknown, unknown>;
  };
}

/**
 * Each replaced class's definition, by class; none when nothing is replaced, so a runtime without
 * replacements looks none up. Dies with a `TypeError` when one class is named twice.
 */
export const replacementsOf = (
  replace: ReadonlyArray<Replacement>
): Effect.Effect<ReadonlyMap<object, Definition<unknown, unknown>> | undefined> =>
  Effect.suspend(() => {
    if (replace.length === 0) {
      return Effect.succeed(undefined);
    }
    const replacements = new Map<object, Definition<unknown, unknown>>();
    for (const replacement of replace) {
      const { node, definition } = replacement[replacementKey];
      if (replacements.has(node)) {
        return Effect.die(
          new TypeError(`frond: node ${definition.name} is replaced more than once`)
        );
      }
      replacements.set(node, definition);
    }
    return Effect.succeed(replacements);
  });

export interface RuntimeOptions {
  /** The host's realm; every node's state box is made in it. */
  readonly realm: Realm;
  /**
   * The sinks the runtime's events are handed to, each reading in a fiber of its own from the
   * runtime's first event. Delivery at stop is best effort: stop ends each sink's queue, then
   * interrupts its fiber without waiting on it, so events a sink has not read by then are lost.
   * Starting the runtime dies with a `RangeError` when a capacity is not a whole number of at
   * least 1.
   */
  readonly sinks?: ReadonlyArray<Sink>;
  /**
   * The reporters each `report`-class failure report is handed to, once, and each `expected` one
   * to those that ask for it, each reading its own
   * queue in a fiber of its own from the runtime's start, as a sink does: a reporter's failure is
   * dropped where it is read. The queue holds the reporter's `capacity`, a sink's default count
   * when it names none, and drops its oldest when full, and delivery at stop is best effort.
   * Starting the runtime dies with a `RangeError` when a capacity is not a whole number of at
   * least 1.
   */
  readonly reporters?: ReadonlyArray<Reporter>;
  /**
   * How long one incarnation's close may run: stopping its call, its acquire and its live body,
   * then its finalizers, not counting the wait for its dependents' closes, which each have their
   * own. Past it the close is given up on: the overrun is reported, the incarnation counts as
   * closed, its dependencies and readers go on, and its cleanup goes on in the background, which
   * `stop` does not wait for. A node's acquire may declare its own `closeTimeout` in its place.
   * Every runtime declares one; `"unbounded"` declares none. Starting the runtime dies with a
   * `TypeError` when it is missing and a `RangeError` when it is not a positive finite duration.
   */
  readonly closeTimeout: Timeout;
  /**
   * The classes whose fakes run in their place for the life of this runtime, each at most once, as
   * for a demo or offline mode. A replaced class stays the instance's identity: its handle, its
   * dependents and its failures name it. Starting the runtime dies with a `TypeError` when one
   * class is replaced twice.
   */
  readonly replace?: ReadonlyArray<Replacement>;
}

/** What `makeRuntime` takes: it reads `replacements`, which `start` makes from `replace`. */
export interface RuntimeHost extends Omit<RuntimeOptions, "replace"> {
  readonly scheduler: Scheduler;
  /** The runtime's id; one is minted when absent. */
  readonly id?: string;
  /**
   * The definition each replaced class runs instead of its own, read on every look at a class's
   * definition. The class stays the instance's identity: its handle and its dependents name it.
   */
  readonly replacements?: ReadonlyMap<object, Definition<unknown, unknown>> | undefined;
}

// A close limit as an instance takes it: absent for none.
const closeTimeoutOf = (limit: CloseLimit): { readonly closeTimeout?: Duration.Duration } =>
  limit === unbounded ? {} : { closeTimeout: limit };

/**
 * How far a runtime is from its end: `Running`, `Stopping` while the shutdown `stop` began runs,
 * with what its end completes, and `Stopped` once it ended.
 */
type StopPhase =
  | { readonly _tag: "Running" }
  | { readonly _tag: "Stopping"; readonly shutdown: Deferred.Deferred<void> }
  | { readonly _tag: "Stopped" };

const running: StopPhase = { _tag: "Running" };
const stoppedPhase: StopPhase = { _tag: "Stopped" };

const stoppedRead: Effect.Effect<never, ReadError> = Effect.fail({
  _tag: "Interrupted",
  reason: "Stopped",
});

type AnyNode = NodeClass<unknown, unknown, unknown, unknown, unknown, unknown, ValidityPolicy>;

const declaresParams = (definition: Definition<unknown, unknown>): boolean =>
  definition.params !== undefined;

/** A class and the canonical form of the key that names one of its instances. */
interface Named {
  readonly node: AnyNode;
  readonly text: string;
  readonly key: unknown;
}

// Writes `value` at an instance's class and key text.
const setAt = <V>(byClass: Map<object, Map<string, V>>, instance: Named, value: V): void => {
  const byKey = byClass.get(instance.node) ?? new Map<string, V>();
  byClass.set(instance.node, byKey.set(instance.text, value));
};

// The calls of a node, one per declared name. The definition keeps every input erased; the
// handle's type restores each one from the declaration.
const callsOf = <Ops>(
  names: Iterable<string>,
  call: (name: string, input: unknown) => Effect.Effect<unknown, ReadError>
): Calls<Ops> =>
  Object.fromEntries(
    Array.from(names, (name) => [name, (input: unknown) => call(name, input)])
  ) as Calls<Ops>;

/** Makes a runtime on the caller's scheduler, capturing the caller's context. */
export const makeRuntime = ({
  realm,
  scheduler,
  replacements,
  sinks = [],
  reporters = [],
  id = mintRuntimeId(),
  closeTimeout,
}: RuntimeHost): Effect.Effect<Runtime> =>
  Effect.gen(function* () {
    const closeLimit = closeLimitOf(closeTimeout, "a runtime's close");
    // A class's definition, or the one it was replaced with.
    const definitionOf = (node: AnyNode): Definition<unknown, unknown> =>
      replacements?.get(node) ?? node[definitionKey];

    // The class each name names in this runtime, claimed by the first use of the class: tools and
    // events tell nodes apart by name, so a second class under a claimed name throws a
    // `TypeError`. A fake runs under its original class, so it claims nothing of its own.
    const classByName = new Map<string, AnyNode>();
    const claim = (node: AnyNode, name: string): void => {
      const claimed = classByName.get(name);
      if (claimed === undefined) {
        classByName.set(name, node);
      } else if (claimed !== node) {
        throw new TypeError(`frond: two node classes are named ${name} in one runtime`);
      }
    };

    // The text that names an instance: a structure key's key text, which throws a `TypeError`
    // when the key is not plain data, and `""` for a singleton. A class under a name another class
    // claimed throws its `TypeError` first.
    const textOf = (node: AnyNode, key: unknown): string => {
      const { key: declaration, name } = definitionOf(node);
      claim(node, name);
      if (declaration.keyed) {
        return keyText(key);
      }
      if (key !== undefined) {
        throw new TypeError(`frond: node ${name} declares no key, but was named with one`);
      }
      return "";
    };

    // Names an instance by its key's canonical form: its key text, and the frozen copy the
    // instance keeps, both from one read of the key.
    const named = (node: AnyNode, key: unknown): Named => {
      const { key: declaration, name } = definitionOf(node);
      if (!declaration.keyed) {
        return { node, text: textOf(node, key), key: undefined };
      }
      claim(node, name);
      const { text, value } = canonicalOf("key", key);
      return { node, text, key: value };
    };

    // The instances a declaration names, each through `Dependency.on` with its key. A declaration
    // reads only its key, and one key names one instance, so the cycle walk, the instances an
    // acquire reads, and a retry's targets all read one graph.
    const declaredBy = (instance: Named): ReadonlyArray<readonly [string, Named]> =>
      Object.entries<Dependencies[string]>(
        definitionOf(instance.node).dependencies?.(instance.key) ?? {}
      ).map(([declaredAs, entry]) => [declaredAs, named(entry.node as AnyNode, entry.key)]);

    // The canonical first params of an instance; none for a node that declares no params.
    const firstParamsOf = (instance: Named): Canonical => {
      const { params } = definitionOf(instance.node);
      return params === undefined ? noValue : canonicalOf("params", params(instance.key));
    };

    const context = yield* Effect.context<never>();
    // An app that installed no tracer has nowhere to send a span, so it opens none and pays for
    // none: Effect's own default tracer still builds each span it is asked for.
    const traced = Context.get(context, Tracer.Tracer) !== Tracer.nativeTracer;
    // How far the runtime is from its end: `Running`, then `Stopping` once `stop` began, with the
    // shutdown's end every caller of `stop` awaits, then `Stopped`, set as the shutdown's last act
    // but the events' end, before any caller of `stop` resumes. The app's channels stop as the
    // runtime starts stopping, and its events once it has stopped.
    let phase: StopPhase = running;
    const channels = makeChannels(context, () => phase._tag !== "Running");
    const clock = yield* Clock.clockWith((current) => Effect.succeed(current));
    const events = makeEvents(context, clock, () => phase._tag === "Stopped");
    for (const sink of sinks) {
      events.attach(sink);
    }
    for (const reporter of reporters) {
      events.attachReporter(reporter);
    }
    const reports = makeReports(id, clock, events.deliver, (thrown) => {
      Effect.runForkWith(context)(
        Effect.annotateLogs(
          Effect.logError(
            "frond: a failure's classification threw; it is reported as unclassified",
            Cause.die(thrown)
          ),
          { "frond.runtime.id": id }
        )
      );
    });
    // The weak index: each class's records by the canonical text of their key, `""` for a node
    // without one. Each is held weakly, so a record nobody holds is collected and its entry is
    // swept once enough have gone. Whatever can still reach a record keeps it answering here, so a
    // key never has two.
    const handles = new Map<object, Map<string, WeakRef<Following>>>();
    // The resident records: each one whose instance's cell is not `Empty`, in the order it left
    // rest. The set holds them, so a record at work outlives its last handle, and one at rest is
    // held only by whoever holds it.
    const resident = new Set<Following>();
    // The close fibers of every instance, the one set `stop` waits on.
    const closes = new Set<Fiber.Fiber<void>>();
    // The runtime's one job count: every instance's steps take their job ids from it, so a job id,
    // and the incarnation the job that acquired it names, is unique in the runtime.
    let minted = 0;
    const mint = (): number => {
      minted += 1;
      return minted;
    };
    const workflows = makeWorkflows({
      context,
      stopping: () => phase._tag !== "Running",
      trace: events.workflows,
      spans: workflowSpansOf(id, traced),
      reports: reports.workflows,
    });

    // A class and key's record, which every handle of the key is. It makes the key's one instance
    // on first need and keeps it for its whole life: nothing else makes one for the key. Each
    // computed holds the instance, and the instance its record, so whoever holds a computed holds
    // the record.
    // The instance is made by the record's first computed or request, so a handle only taken makes
    // none. Its members are written once, on the class, and each Effect and computed is made on
    // first use, so a handle holds only what was used. A read, a call or a refresh answers `Stopped`
    // once `stop` began; an evict or a retry reaches only an instance already made. A record that
    // made no instance before `stop` began never makes one, and its computeds read the empty state.
    class Following {
      readonly #named: Named;
      readonly #first: Canonical;
      readonly #definition: Definition<unknown, unknown>;
      #instance: Instance<unknown> | undefined = undefined;
      #state: Computed<Projection<unknown>> | undefined = undefined;
      #params: Computed<unknown> | undefined = undefined;
      #aimedParams: Computed<unknown> | undefined = undefined;
      #refreshState: Computed<RefreshState> | undefined = undefined;
      #busy: Computed<boolean> | undefined = undefined;
      #landedAt: Computed<number | undefined> | undefined = undefined;
      #revision: Computed<number> | undefined = undefined;
      #validityState: Computed<ValidityState> | undefined = undefined;
      #read: Effect.Effect<unknown, ReadError> | undefined = undefined;
      #evict: Effect.Effect<void> | undefined = undefined;
      #retry: Effect.Effect<void> | undefined = undefined;
      #operations: AnyHandle["operations"] | undefined = undefined;
      #validity: ErasedValidity | undefined = undefined;

      constructor(named: Named, first: Canonical) {
        this.#named = named;
        this.#first = first;
        this.#definition = definitionOf(named.node);
      }

      /** The class and key the record answers. */
      address(): Named {
        return this.#named;
      }

      /** The key's instance, made now unless `stop` began. */
      instanceOf(): Instance<unknown> | undefined {
        if (this.#instance === undefined && phase._tag === "Running") {
          this.#instance = this.#make();
        }
        return this.#instance;
      }

      /** The key's instance once made, whether or not `stop` began. */
      made(): Instance<unknown> | undefined {
        return this.#instance;
      }

      // The key's instance once made, and none once `stop` began: an evict or a retry then reaches
      // nothing, since every instance is being disposed.
      #present(): Instance<unknown> | undefined {
        return phase._tag === "Running" ? this.#instance : undefined;
      }

      // The instance starts from the key's first params, read once, when the record was made. Its
      // residency, told as its cell leaves and comes back to `Empty`, puts the record in the
      // resident set and takes it out. It forks its work in the runtime's own context, so its
      // bodies run on the scheduler of the caller that started the runtime.
      #make(): Instance<unknown> {
        const named = this.#named;
        const {
          acquire,
          opaqueAcquire,
          closeTimeout: ownCloseLimit,
          operations,
          dependencies,
          withoutDependencies,
          refresh,
          live,
          name,
          resultValidity,
          constructs,
        } = this.#definition;
        const where = whereOf(id, name);
        return newInstance(
          {
            realm,
            scheduler,
            key: named.key,
            params: this.#first,
            acquire,
            opaqueAcquire,
            ...closeTimeoutOf(ownCloseLimit ?? closeLimit),
            node: constructs ?? named.node,
            name,
            operations,
            resultValidity,
            channels,
            trace: events.traceOf(name, named.text),
            spans: spansOf(where, traced),
            where,
            reports: reports.instanceOf(name),
            retryTargets: () => retryFrom(this),
            resident: (now) => {
              if (now) {
                resident.add(this);
              } else {
                resident.delete(this);
              }
            },
            closes,
            mint,
            stopped: () => phase._tag === "Stopped",
            ...(refresh === undefined ? {} : { refresh }),
            ...(live === undefined ? {} : { live }),
            ...(dependencies === undefined
              ? {}
              : { dependencies: () => resolveDependencies(named) }),
            ...(withoutDependencies === undefined ? {} : { withoutDependencies }),
          },
          context
        );
      }

      // A computed of the key's instance, which holds the record through its options, so whoever
      // holds the computed holds both. It holds `empty` for good when the record has no instance
      // and never will.
      #through<V>(field: (each: Instance<unknown>) => Computed<V>, empty: V): Computed<V> {
        const made = this.instanceOf();
        return made === undefined
          ? Box.make(realm, empty)
          : Computed.make(realm, (read) => read(field(made)));
      }

      // A read, call or refresh reaches the key's instance, made if there is none, resolved in
      // the step that registers the request on it. Once `stop` began it posts nothing: a job
      // posted after its instance's dispose and closes have run is one `stop` would not wait for,
      // and it would write the realm after `stop` answered.
      protected using<X>(
        request: (each: Instance<unknown>) => Request<X>
      ): Effect.Effect<X, ReadError> {
        return requestOn(
          () => (phase._tag === "Running" ? this.instanceOf() : undefined),
          request,
          stoppedRead
        );
      }

      get state(): Computed<Projection<unknown>> {
        this.#state ??= this.#through<Projection<unknown>>((each) => each.state, idle);
        return this.#state;
      }

      get params(): Computed<unknown> {
        this.#params ??= this.#through<unknown>((each) => each.params, this.#first.value);
        return this.#params;
      }

      get aimedParams(): Computed<unknown> {
        this.#aimedParams ??= this.#through<unknown>((each) => each.aimedParams, this.#first.value);
        return this.#aimedParams;
      }

      get refreshState(): Computed<RefreshState> {
        this.#refreshState ??= this.#through<RefreshState>((each) => each.refreshState, settled);
        return this.#refreshState;
      }

      get busy(): Computed<boolean> {
        this.#busy ??= this.#through((each) => each.busy, false);
        return this.#busy;
      }

      get landedAt(): Computed<number | undefined> {
        this.#landedAt ??= this.#through<number | undefined>((each) => each.landedAt, undefined);
        return this.#landedAt;
      }

      get revision(): Computed<number> {
        this.#revision ??= this.#through((each) => each.revision, 0);
        return this.#revision;
      }

      get read(): Effect.Effect<unknown, ReadError> {
        this.#read ??= Effect.map(
          this.using((each) => each.readRequest()),
          (linked) => linked.value
        );
        return this.#read;
      }

      get evict(): Effect.Effect<void> {
        this.#evict ??= Effect.suspend(() => this.#present()?.evict ?? Effect.void);
        return this.#evict;
      }

      get retry(): Effect.Effect<void> {
        this.#retry ??= Effect.suspend(() => {
          const each = this.#present();
          return each === undefined ? Effect.void : each.retry(() => retryFrom(this));
        });
        return this.#retry;
      }

      // A call's input is taken when the operation is called, as a refresh's params are: plain
      // data as a frozen copy, so a later write to the caller's object changes nothing the body
      // runs with, and any other value as the caller's own, compared by identity.
      get operations(): AnyHandle["operations"] {
        this.#operations ??= callsOf(this.#definition.operations.keys(), (name, input) =>
          takingInput(input, (taken) =>
            withCallerSpan((parent) =>
              Effect.flatMap(currentLane, (inside) =>
                this.using(
                  offOwnLaneRequest(`operation ${name}`, (each: Instance<unknown>) =>
                    each.callRequest(name, taken ?? noValue, parent)
                  )(inside)
                )
              )
            )
          )
        );
        return this.#operations;
      }

      get validity(): ErasedValidity {
        if (this.#validity === undefined) {
          const state = (): Computed<ValidityState> => {
            this.#validityState ??= this.#through<ValidityState>(
              (each) => each.validity().state,
              current
            );
            return this.#validityState;
          };
          this.#validity =
            this.#definition.resultValidity.policy === "static"
              ? {
                  get state() {
                    return state();
                  },
                }
              : {
                  get state() {
                    return state();
                  },
                  invalidate: Effect.suspend(
                    () => this.#present()?.validity().invalidate ?? Effect.void
                  ),
                };
        }
        return this.#validity;
      }
    }

    // A record of a node that declares a refresh. Its refresh is made on first use and kept, so
    // it works taken off the handle too. The params are taken now, so a later write to the
    // caller's object changes nothing the refresh aims at.
    class Refreshing extends Following {
      readonly #declares: boolean;
      #refresh: ((params?: unknown) => Effect.Effect<void, ReadError>) | undefined = undefined;

      constructor(named: Named, first: Canonical, declares: boolean) {
        super(named, first);
        this.#declares = declares;
      }

      get refresh(): (params?: unknown) => Effect.Effect<void, ReadError> {
        this.#refresh ??= (params) =>
          takingParams(this.#declares, params, (taken) =>
            withCallerSpan((parent) =>
              Effect.flatMap(currentLane, (inside) =>
                this.using(
                  offOwnLaneRequest("a refresh", (each: Instance<unknown>) =>
                    each.refreshRequest(taken, parent)
                  )(inside)
                )
              )
            )
          );
        return this.#refresh;
      }
    }

    // Each handle holds its members as its own, so a spread copy of it, such as `{ ...handle }`,
    // has them too: each is the class's own getter, one function for every handle, so a handle
    // holds a slot per member and no closure.
    const membersOf = (
      prototype: object,
      names: ReadonlyArray<string>
    ): Record<string, PropertyDescriptor> => {
      const members: Record<string, PropertyDescriptor> = {};
      for (const name of names) {
        const get = Object.getOwnPropertyDescriptor(prototype, name)?.get;
        if (get !== undefined) {
          members[name] = { get, enumerable: true };
        }
      }
      return members;
    };
    const followingMembers = membersOf(Following.prototype, [
      "state",
      "read",
      "evict",
      "retry",
      "operations",
      "params",
      "aimedParams",
      "refreshState",
      "busy",
      "landedAt",
      "revision",
      "validity",
    ]);
    const refreshingMembers = {
      ...followingMembers,
      ...membersOf(Refreshing.prototype, ["refresh"]),
    };

    // The record the weak index holds for a class and key, if anyone still holds it.
    const recordAt = (instance: Named): Following | undefined =>
      handles.get(instance.node)?.get(instance.text)?.deref();

    // How many entries the weak index holds, and how many it may hold before the dead are swept.
    // A swept key's cycle walk goes too, so a key used once costs nothing once it is collected.
    let entries = 0;
    let sweepAt = 64;
    const remember = (instance: Named, record: Following): void => {
      if (handles.get(instance.node)?.get(instance.text) === undefined) {
        entries += 1;
      }
      setAt(handles, instance, new WeakRef(record));
      if (entries > sweepAt) {
        // A walk can reach a key that never gets a handle when a demand is
        // interrupted. No per-handle sweep can find those keys. Forget the
        // whole cycle cache here and let the next acquire rebuild what it uses.
        acyclic = new WeakMap();
        for (const [node, byKey] of handles) {
          for (const [text, ref] of byKey) {
            if (ref.deref() === undefined) {
              byKey.delete(text);
              entries -= 1;
            }
          }
          if (byKey.size === 0) {
            handles.delete(node);
          }
        }
        sweepAt = Math.max(64, entries * 2);
      }
    };

    // A class and key's record, made on its first use and answered for every later one while
    // anyone holds it. It makes no instance: its first computed or request does. Its first params
    // are read from its key now, so first params that are not plain data throw from here.
    const recordOf = (instance: Named): Following => {
      const known = recordAt(instance);
      if (known !== undefined) {
        return known;
      }
      const definition = definitionOf(instance.node);
      const first = firstParamsOf(instance);
      const record =
        definition.refresh === undefined
          ? Object.defineProperties(new Following(instance, first), followingMembers)
          : Object.defineProperties(
              new Refreshing(instance, first, declaresParams(definition)),
              refreshingMembers
            );
      remember(instance, record);
      return record;
    };

    // The keys of each class whose declared dependencies were walked and reach no cycle.
    let acyclic = new WeakMap<object, Set<string>>();

    // Walks the declarations from `instance`, depth first. A class met again with the same key on
    // the walk's own path closes a cycle, named by class from that instance back to itself.
    const findCycle = (
      instance: Named,
      path: ReadonlyArray<Named>
    ): ReadonlyArray<string> | undefined => {
      const repeat = path.findIndex(
        (each) => each.node === instance.node && each.text === instance.text
      );
      if (repeat !== -1) {
        return [...path.slice(repeat), instance].map((each) => definitionOf(each.node).name);
      }
      if (acyclic.get(instance.node)?.has(instance.text) === true) {
        return undefined;
      }
      for (const [, dependency] of declaredBy(instance)) {
        const cycle = findCycle(dependency, [...path, instance]);
        if (cycle !== undefined) {
          return cycle;
        }
      }
      const walked = acyclic.get(instance.node) ?? new Set<string>();
      acyclic.set(instance.node, walked.add(instance.text));
      return undefined;
    };

    // Evaluating the declarations may throw the `TypeError` of a key that is not plain data, which
    // `Effect.suspend` turns into a defect of the acquire.
    const resolveDependencies = (
      instance: Named
    ): Effect.Effect<ReadonlyArray<ResolvedDependency>> =>
      Effect.suspend(() => {
        const cycle = findCycle(instance, []);
        if (cycle !== undefined) {
          return Effect.die(new DependencyCycle({ path: cycle }));
        }
        const resolved: Array<ResolvedDependency> = [];
        for (const [declaredAs, dependency] of declaredBy(instance)) {
          const record = recordOf(dependency);
          if (record.instanceOf() === undefined) {
            return Effect.interrupt; // the runtime stopped
          }
          const definition = definitionOf(dependency.node);
          resolved.push({
            declaredAs,
            name: definition.name,
            instance: () => record.instanceOf(),
            operations: [...definition.operations.keys()],
            refreshes: definition.refresh !== undefined,
            declaresParams: declaresParams(definition),
          });
        }
        return Effect.succeed(resolved);
      });

    // The instances a retry of `record`'s instance restarts, read in the retry's job. A dependency
    // is one its declarations name whose record made an instance: one never made never failed.
    // The walk reaches a dependency only below a node that failed with `DependencyFailed`, whose
    // declarations were already evaluated without a throw.
    const retryFrom = (record: Following): ReadonlyArray<Instance<unknown>> =>
      retryTargets(
        record,
        (each) => each.made()?.fault(),
        (each) =>
          declaredBy(each.address()).flatMap(([, dependency]) => {
            const found = recordAt(dependency);
            return found?.made() === undefined ? [] : [found];
          })
      ).flatMap((each) => each.made() ?? []);

    const handle = <
      A,
      E,
      Ops,
      K,
      P,
      R,
      V extends ValidityPolicy,
      I extends object,
      G extends K = K,
    >(
      node: NodeClass<A, E, Ops, K, P, R, V> & (new () => I),
      ...key: ExactKeyArguments<K, G>
    ): Handle<I, E, Ops, P, R, V> => {
      // The key is walked once for its text; only a handle not made yet walks it again for its
      // canonical form.
      const text = textOf(node as AnyNode, key[0]);
      const answered: AnyHandle =
        handles.get(node)?.get(text)?.deref() ?? recordOf(named(node as AnyNode, key[0]));
      // Every handle is made from its class's own definition: its instance answers `A`, its params
      // are `P`, its operations are the declared ones, and it has a `refresh` exactly when `R` is a
      // refresh. Each failure it answers or holds is one its acquire, a call's body or the refresh
      // body ended in, kept as a `Failed`, so `E`, each operation's failure and `R`'s type them;
      // anything else it died of is a `Defect`. A stopped handle answers no value.
      // Its value is the class's instance, `I`, constructed for each incarnation, which may fail
      // with `NodeConstructionFailed` when the class declares a member.
      return answered as Handle<I, E, Ops, P, R, V>;
    };

    // Waits for every dispose to be stepped, which starts every close its instance still owes,
    // then for the closes, which each wait for their dependents' as they run, and may start more
    // as they end.
    const settle = (disposes: ReadonlyArray<Fiber.Fiber<void>>): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* Effect.forEach(disposes, Fiber.await, { discard: true });
        while (closes.size > 0) {
          yield* Effect.forEach([...closes], Fiber.await, { discard: true });
        }
      });

    // Post each dispose before interrupting its unstarted acquire and body: its observer can post
    // Settled synchronously, which must land behind Dispose so readers answer Stopped. Started
    // bodies are interrupted by their close fibers, so no author cleanup runs on this stack. Every
    // instance any record made is disposed, at rest or not, so a request posted before `stop` on
    // one at rest meets its dispose. The wait runs in a fiber of its own, which a waiting caller
    // cannot interrupt. It completes `shutdown` as it ends, and it starts even if a step before it
    // throws, so the runtime never stays `Stopping` with every later `stop` waiting for good.
    const begin = (shutdown: Deferred.Deferred<void>): void => {
      const disposes: Array<Fiber.Fiber<void>> = [];
      try {
        channels.stop();
        for (const byKey of handles.values()) {
          for (const ref of byKey.values()) {
            const made = ref.deref()?.made();
            if (made !== undefined) {
              // A dispose posts its intent as it starts, so every one is posted when the loop ends.
              disposes.push(Effect.runForkWith(context)(made.dispose));
              made.interruptUnstarted();
            }
          }
        }
      } finally {
        // The workflow runs end before the closes are waited for, and the events stop once they
        // have ended, so the ends both emit are read.
        Effect.runForkWith(context)(
          Effect.ensuring(
            Effect.andThen(workflows.stop, settle(disposes)),
            Effect.sync(() => {
              resident.clear();
              phase = stoppedPhase;
              events.stop();
              Deferred.doneUnsafe(shutdown, Exit.void);
            })
          )
        );
      }
    };
    // The runtime is `Stopping` before the shutdown begins, so a caller that anything the shutdown
    // does answers, such as a workflow run it interrupts, meets a runtime that admits no new work.
    const stop: Effect.Effect<void> = Effect.suspend(() => {
      if (phase._tag === "Running") {
        const shutdown = Deferred.makeUnsafe<void>();
        phase = { _tag: "Stopping", shutdown };
        begin(shutdown);
      }
      return phase._tag === "Stopping" ? Deferred.await(phase.shutdown) : Effect.void;
    });

    const runtime: Runtime = {
      id,
      handle,
      stop,
      publish: channels.publish,
      subscribe: channels.subscribe,
      events: events.stream,
      // A run answers what its program answered, and its recover is handed the program's own
      // cause, so the run is typed by the workflow it was handed.
      workflow: <A, F extends ReadError, I>(
        workflow: Workflow<A, F, I>,
        ...input: undefined extends I ? [input?: I] : [input: I]
      ) =>
        workflows.run(
          workflow as unknown as Workflow<unknown, ReadError, unknown>,
          runtime,
          input[0]
        ) as Effect.Effect<A, F | ReadError<never>>,
      inspect: () =>
        phase._tag !== "Running"
          ? []
          : inspect(
              [...resident].flatMap((record) => {
                const made = record.made();
                const { node, text } = record.address();
                return made === undefined
                  ? []
                  : [{ node: definitionOf(node).name, keyText: text, instance: made }];
              })
            ),
      [nodeAtKey]: (name) => classByName.get(name),
      [Symbol.asyncDispose]: () => Effect.runPromise(stop),
    };
    return runtime;
  });

/**
 * Starts a runtime and its scheduler in the caller's context. A defect that no call answers, such
 * as a live body's, a finalizer's, or a throwing Sorus watcher's, is logged at the error level
 * through the loggers of that context, so the app's logger sees it and nothing throws at the host.
 * The line is annotated with the runtime's id and, for a defect a node's work reported, the node,
 * and the incarnation, under the names the work's spans carry.
 */
export const start = (options: RuntimeOptions): Effect.Effect<Runtime> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const replacements = yield* replacementsOf(options.replace ?? []);
    const id = mintRuntimeId();
    // The scheduler reports each defect in a dispatcher task of its own, so the log runs there,
    // never on the stack of the job that found it.
    const scheduler = yield* makeScheduler((defect, at) => {
      Effect.runForkWith(context)(
        Effect.annotateLogs(Effect.logError("frond: a defect no call answers", Cause.die(defect)), {
          "frond.runtime.id": id,
          ...at,
        })
      );
    });
    return yield* makeRuntime({ ...options, replacements, scheduler, id });
  });
