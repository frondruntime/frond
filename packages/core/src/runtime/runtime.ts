// The runtime: one realm, one scheduler, and one instance per node class and key, made on first use
// in a scope of its own inside the runtime's. Two keys name the same instance when their canonical
// forms are equal; a node without a key has one instance. An instance an evict ended is destroyed in
// the job that brings it back to `Empty` with nothing waiting and no request held on it, which a
// withdrawn acquire never does:
// the runtime forgets it and closes its scope, and the class and key's next use makes a new one,
// with the next ordinal, at its first incarnation and its key's first params. A handle is an
// address, the class and key: taking one makes no instance, and neither does reading or watching
// its state, which reads `Idle` while the key has none. Its read, call or refresh makes the key's
// instance, and its state follows the key to whichever instance the key has, however it was made.
// The runtime holds a key's handle weakly, so a key nobody holds a handle to, and that has no
// instance, costs nothing; while someone holds it, the key answers that handle. Ordinals are
// never reused. A read, call or refresh resolves the key's instance in the step that registers it
// there, and holds that instance until its job runs, so no request ever meets a destroyed one.
// The first act of `stop` posts every instance's
// dispose and interrupts its unstarted acquire, in one synchronous act, before any finalizer runs:
// from then on `handle` never touches the scope, a read or an evict answers before it reaches the
// kernel, and a read already posted meets its instance's dispose and answers `Stopped`.
// An operation called after `stop` began answers `Stopped` the same way, unless its input is not
// plain data: that dies with its `TypeError`, as it would before `stop`.
// `stop` then closes the scope, whose finalizers wait for each instance's closes. Each close runs in
// a fiber of its own, so the closes of different nodes run concurrently, in no promised order, but
// a dependency's close waits for its dependents'.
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
// it before the scope closes.
//
// The runtime's events ride a channel of their own, read by `events` and by the sinks it was
// started with, each sink attached before the first job. They outlast the app's channels: `stop`
// stops them last, once the scope has closed, so every end its closes emit reaches every reader,
// then ends each stream and each sink's queue, and waits on no consumer here either.
//
// `inspect` reads every instance in the order it was made, from what the runtime already keeps,
// and answers none once `stop` began, since every instance is then being disposed.
import { Box, Computed, Realm } from "@frondruntime/sorus-effect";
import {
  Cause,
  Clock,
  Context,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Scope,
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
import { type Inspection, inspect, type Made } from "./inspection";
import { type Instance, makeInstance, type ResolvedDependency } from "./instance";
import { fork, settled } from "./instanceState";
import type { Commits } from "./job";
import { idle, type Projection } from "./projection";
import { takingParams } from "./refreshRouting";
import { makeReports } from "./reports";
import { type Request, requestOn } from "./request";
import { retryTargets } from "./retry";
import {
  mintRuntimeId,
  noSpans,
  noWorkflowSpans,
  spansOf,
  whereOf,
  withCallerSpan,
  workflowSpansOf,
} from "./spans";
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

export interface Runtime {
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
    ...input: undefined extends I ? [input?: I] : [input: I]
  ) => Effect.Effect<A, F | ReadError<never>>;
  /**
   * Every instance the runtime made and has not destroyed, in the order it was made, as it stands
   * now: its node, ordinal,
   * key, incarnation, state, params, refresh state, the call it runs, whether its live body runs,
   * and the instances its current incarnation is linked to. Unlike an event, an entry holds the
   * application's values as they are. Runs no author code and never throws; none once `stop`
   * began.
   */
  readonly inspect: () => Inspection;
  /** The node class of the instance with this ordinal; `undefined` for none, or once destroyed. */
  readonly [nodeAtKey]: (ordinal: number) => unknown;
}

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
}

export interface RuntimeHost extends RuntimeOptions {
  readonly scheduler: Scheduler;
  /** The runtime's id; one is minted when absent. */
  readonly id?: string;
  /**
   * The definition each replaced class runs instead of its own, read on every look at a class's
   * definition. The class stays the instance's identity: its handle and its dependents name it.
   */
  readonly replacements?: ReadonlyMap<object, Definition<unknown, unknown>>;
}

// A close limit as an instance takes it: absent for none.
const closeTimeoutOf = (limit: CloseLimit): { readonly closeTimeout?: Duration.Duration } =>
  limit === unbounded ? {} : { closeTimeout: limit };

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

/**
 * A class and key's handle as the runtime keeps it; the box holding the instance it reads, which
 * holds none while the key has no instance, and is absent for a handle first taken after `stop`;
 * and the key's first params, which every instance made for the key starts from.
 */
interface Kept {
  readonly handle: AnyHandle;
  /** The class and key the handle names. */
  readonly instance: Named;
  readonly first: Canonical;
  /** The box of the instance the handle reads, made with its first computed; none before. */
  bound: Box<Instance<unknown> | undefined> | undefined;
}

// Each class's handles by key text, each held weakly: a handle nobody holds is collected, and its
// entry is swept once enough have gone. What the runtime keeps of a handle is held by the handle.
type HandleMap = Map<object, Map<string, WeakRef<AnyHandle>>>;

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
    const scope = Scope.makeUnsafe();
    const channels = makeChannels(context);
    const clock = yield* Clock.clockWith((current) => Effect.succeed(current));
    const events = makeEvents(context, clock);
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
    // Each class's handles and instances by the canonical text of their key, `""` for a node
    // without one. An instance is made on its key's first read, call or refresh,
    // through a handle or a dependent's acquire, and again on the first use after it was destroyed.
    const handles: HandleMap = new Map();
    const byNode = new Map<object, Map<string, Instance<unknown>>>();
    // Every instance not destroyed, in the order it was made, with its ordinal and its node's
    // name, which its events carry too, and the class and key it was made for, so a retry can walk
    // its declarations. Ordinals count every instance made, from 1.
    const instances = new Map<
      Instance<unknown>,
      Made & { readonly instance: Instance<unknown>; readonly named: Named }
    >();
    let ordinals = 0;
    let closing: Fiber.Fiber<void> | undefined;
    // Set as the shutdown's last act, before any caller of `stop` resumes.
    let stopped = false;
    const workflows = makeWorkflows({
      context,
      stopping: () => closing !== undefined,
      trace: events.workflows,
      spans: traced ? workflowSpansOf(id) : noWorkflowSpans,
      reports: reports.workflows,
    });
    let stoppedState: Computed<Projection<never>> | undefined;
    let stoppedRefreshState: Computed<RefreshState> | undefined;
    let stoppedBusy: Computed<boolean> | undefined;
    let stoppedLandedAt: Computed<number | undefined> | undefined;
    let stoppedValidity: Computed<ValidityState> | undefined;

    // The instance a key's handle reads: the one its box holds once a computed of the handle made
    // the box, and else the one the key has now, since a box is bound in the job that makes or
    // destroys its instance and the key's map changes in the same job.
    const boundOf = (kept: Kept): Box<Instance<unknown> | undefined> => {
      kept.bound ??= Box.make<Instance<unknown> | undefined>(
        realm,
        byNode.get(kept.instance.node)?.get(kept.instance.text)
      );
      return kept.bound;
    };

    // A class and key's handle while the runtime runs. Its computeds read the instance its key's
    // box holds, and the empty state while it holds none, so reading or watching it makes no
    // instance. The box and each computed are made on first read, so a handle only read, called or
    // evicted, as a key used once is, keeps none. Its members are written once, on the class, and
    // each Effect and the operations are made on first use, so a handle holds only what was used.
    // A read, a call or a refresh goes to the key's instance now, made if there is none, and
    // answers `Stopped` once `stop` began; an evict or a retry reaches only an instance there is.
    class Following {
      readonly #kept: Kept;
      readonly #definition: Definition<unknown, unknown>;
      #state: Computed<Projection<unknown>> | undefined = undefined;
      #params: Computed<unknown> | undefined = undefined;
      #refreshState: Computed<RefreshState> | undefined = undefined;
      #busy: Computed<boolean> | undefined = undefined;
      #landedAt: Computed<number | undefined> | undefined = undefined;
      #validityState: Computed<ValidityState> | undefined = undefined;
      #read: Effect.Effect<unknown, ReadError> | undefined = undefined;
      #evict: Effect.Effect<void> | undefined = undefined;
      #retry: Effect.Effect<void> | undefined = undefined;
      #operations: AnyHandle["operations"] | undefined = undefined;
      #validity: ErasedValidity | undefined = undefined;

      constructor(kept: Kept) {
        this.#kept = kept;
        this.#definition = definitionOf(kept.instance.node);
      }

      #through<V>(none: V, field: (each: Instance<unknown>) => Computed<V>): Computed<V> {
        const bound = boundOf(this.#kept);
        return Computed.make(realm, (read) => {
          const each = read(bound);
          return each === undefined ? none : read(field(each));
        });
      }

      #present(): Instance<unknown> | undefined {
        const { instance } = this.#kept;
        return closing !== undefined ? undefined : byNode.get(instance.node)?.get(instance.text);
      }

      // A read, call or refresh reaches the key's instance, made if there is none, resolved in
      // the step that registers the request on it; the key keeps this handle while it is held, so
      // making the instance binds it. Once `stop` began it posts nothing: a job posted after its
      // instance's dispose and closes have run is one `stop` would not wait for, and it would
      // write the realm after `stop` answered.
      protected using<X>(
        request: (each: Instance<unknown>) => Request<X>
      ): Effect.Effect<X, ReadError> {
        return requestOn(
          () => {
            const each = closing === undefined ? instanceOf(this.#kept.instance) : undefined;
            if (each !== undefined && this.#kept.bound !== undefined) {
              bindLater(this.#kept.bound, each);
            }
            return each;
          },
          request,
          stoppedRead
        );
      }

      get state(): Computed<Projection<unknown>> {
        this.#state ??= this.#through<Projection<unknown>>(idle, (each) => each.state);
        return this.#state;
      }

      get params(): Computed<unknown> {
        this.#params ??= this.#through<unknown>(this.#kept.first.value, (each) => each.params);
        return this.#params;
      }

      get refreshState(): Computed<RefreshState> {
        this.#refreshState ??= this.#through<RefreshState>(settled, (each) => each.refreshState);
        return this.#refreshState;
      }

      get busy(): Computed<boolean> {
        this.#busy ??= this.#through(false, (each) => each.busy);
        return this.#busy;
      }

      get landedAt(): Computed<number | undefined> {
        this.#landedAt ??= this.#through<number | undefined>(undefined, (each) => each.landedAt);
        return this.#landedAt;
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
          return each === undefined ? Effect.void : each.retry(() => retryFrom(each));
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
              this.using((each) => each.callRequest(name, taken ?? noValue, parent))
            )
          )
        );
        return this.#operations;
      }

      get validity(): ErasedValidity {
        if (this.#validity === undefined) {
          const state = (): Computed<ValidityState> => {
            this.#validityState ??= this.#through<ValidityState>(
              current,
              (each) => each.validity().state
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

    // A handle of a node that declares a refresh. Its refresh is made on first use and kept, so it
    // works taken off the handle too. The params are taken now, so a later write to the caller's
    // object changes nothing the refresh aims at.
    class Refreshing extends Following {
      readonly #declares: boolean;
      #refresh: ((params?: unknown) => Effect.Effect<void, ReadError>) | undefined = undefined;

      constructor(kept: Kept, declares: boolean) {
        super(kept);
        this.#declares = declares;
      }

      get refresh(): (params?: unknown) => Effect.Effect<void, ReadError> {
        this.#refresh ??= (params) =>
          takingParams(this.#declares, params, (taken) =>
            withCallerSpan((parent) => this.using((each) => each.refreshRequest(taken, parent)))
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
      "refreshState",
      "busy",
      "landedAt",
      "validity",
    ]);
    const refreshingMembers = {
      ...followingMembers,
      ...membersOf(Refreshing.prototype, ["refresh"]),
    };

    const follow = (instance: Named, first: Canonical): Kept => {
      const definition = definitionOf(instance.node);
      const kept: { -readonly [Field in keyof Kept]: Kept[Field] } = {
        handle: undefined as unknown as AnyHandle,
        instance,
        first,
        bound: undefined,
      };
      kept.handle =
        definition.refresh === undefined
          ? Object.defineProperties(new Following(kept), followingMembers)
          : Object.defineProperties(
              new Refreshing(kept, declaresParams(definition)),
              refreshingMembers
            );
      return kept;
    };

    // What the runtime keeps of each handle, for as long as the handle lives.
    const keptOf = new WeakMap<AnyHandle, Kept>();
    const keptAt = (instance: Named): Kept | undefined => {
      const handle = handles.get(instance.node)?.get(instance.text)?.deref();
      return handle === undefined ? undefined : keptOf.get(handle);
    };

    // How many handle entries the map holds, and how many it may hold before the dead are swept.
    let entries = 0;
    let sweepAt = 64;
    const remember = (instance: Named, kept: Kept): void => {
      if (handles.get(instance.node)?.get(instance.text) === undefined) {
        entries += 1;
      }
      keptOf.set(kept.handle, kept);
      setAt(handles, instance, new WeakRef(kept.handle));
      if (entries > sweepAt) {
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

    // Forgets the key's handle entry once nobody holds its handle.
    const forgetDead = (instance: Named): void => {
      const byKey = handles.get(instance.node);
      if (byKey?.get(instance.text)?.deref() === undefined && byKey?.delete(instance.text)) {
        entries -= 1;
        if (byKey.size === 0) {
          handles.delete(instance.node);
        }
      }
    };

    // Binds a handle's box to `made` in a job posted now, so it lands before any job the instance
    // posts later; nothing once the box already holds it, or once `made` was destroyed.
    const bindLater = (
      bound: Box<Instance<unknown> | undefined>,
      made: Instance<unknown>
    ): void => {
      if (Realm.untracked(realm, (read) => read(bound)) === made) {
        return;
      }
      scheduler.post("Bind", () => {
        if (instances.has(made)) {
          Realm.update(realm, (_read, write) => {
            write(bound, made);
            return undefined;
          });
        }
        return [];
      });
    };

    // A class and key first taken after `stop` have no instance and never will. Its handle is cached
    // like any other, so the key still has one handle.
    // Its params are the first params its key names, as an instance's would have been.
    const stoppedHandle = (instance: Named, first: Canonical): AnyHandle => {
      const definition = definitionOf(instance.node);
      stoppedState ??= Box.make<Projection<never>>(realm, idle);
      stoppedRefreshState ??= Box.make<RefreshState>(realm, settled);
      stoppedBusy ??= Box.make(realm, false);
      stoppedLandedAt ??= Box.make<number | undefined>(realm, undefined);
      stoppedValidity ??= Box.make<ValidityState>(realm, current);
      return {
        state: stoppedState,
        read: stoppedRead,
        evict: Effect.void,
        retry: Effect.void,
        operations: callsOf(definition.operations.keys(), () => stoppedRead),
        params: Box.make(realm, first.value),
        refreshState: stoppedRefreshState,
        busy: stoppedBusy,
        landedAt: stoppedLandedAt,
        validity:
          definition.resultValidity.policy === "static"
            ? { state: stoppedValidity }
            : { state: stoppedValidity, invalidate: Effect.void },
        ...(definition.refresh === undefined
          ? {}
          : {
              refresh: (params?: unknown) =>
                takingParams(declaresParams(definition), params, () => stoppedRead),
            }),
      };
    };

    // The keys of each class whose declared dependencies were walked and reach no cycle.
    const acyclic = new WeakMap<object, Set<string>>();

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

    // A class's instance at a key, made in a scope of its own inside the runtime's on first use;
    // none once `stop` began. It starts from `first`, or else the first params its key's handle
    // kept, so its key's params are read once. A handle the key already has is bound to it in a
    // job posted before any the instance posts, so the handle reads its first commit.
    const instanceOf = (instance: Named, first?: Canonical): Instance<unknown> | undefined => {
      const known = byNode.get(instance.node)?.get(instance.text);
      if (known !== undefined) {
        return known;
      }
      if (closing !== undefined) {
        return undefined;
      }
      const kept = keptAt(instance);
      const params = first ?? kept?.first ?? firstParamsOf(instance);
      const {
        acquire,
        closeTimeout: ownCloseLimit,
        operations,
        dependencies,
        refresh,
        live,
        name,
        resultValidity,
        constructs,
      } = definitionOf(instance.node);
      ordinals += 1;
      const ordinal = ordinals;
      const where = whereOf(id, name, ordinal);
      const own = Scope.forkUnsafe(scope);
      // Making an instance in an open scope is synchronous: it makes a box and adds a finalizer. The
      // instance forks every acquire and close in the runtime's captured context.
      const made: Instance<unknown> = Effect.runSyncWith(context)(
        Scope.provide(
          makeInstance({
            realm,
            scheduler,
            key: instance.key,
            params,
            acquire,
            ...closeTimeoutOf(ownCloseLimit ?? closeLimit),
            node: constructs ?? instance.node,
            name,
            operations,
            resultValidity,
            channels,
            trace: events.traceOf(name, ordinal, instance.text),
            spans: traced ? spansOf(where) : noSpans,
            where,
            reports: reports.instanceOf(name, ordinal),
            retryTargets: () => retryFrom(made),
            destroyed: (commits) => {
              forget(instance, made, own, commits);
            },
            stopped: () => stopped,
            ...(refresh === undefined ? {} : { refresh }),
            ...(live === undefined ? {} : { live }),
            ...(dependencies === undefined
              ? {}
              : { dependencies: () => resolveDependencies(instance) }),
          }),
          own
        )
      );
      instances.set(made, {
        node: name,
        ordinal,
        keyText: instance.text,
        instance: made,
        named: instance,
      });
      setAt(byNode, instance, made);
      if (kept?.bound !== undefined) {
        bindLater(kept.bound, made);
      }
      return made;
    };

    // Forgets a destroyed instance in the job that destroyed it: the key's handle, if anyone holds
    // it, reads no instance from the job's commit, and the key's next use makes a new instance. The
    // instance's scope closes in a fiber of its own, and owes no close, since its incarnation ended
    // with its close.
    const forget = (
      instance: Named,
      made: Instance<unknown>,
      own: Scope.Closeable,
      commits: Commits
    ): void => {
      const byKey = byNode.get(instance.node);
      if (byKey?.get(instance.text) === made) {
        byKey.delete(instance.text);
      }
      instances.delete(made);
      acyclic.get(instance.node)?.delete(instance.text);
      const kept = keptAt(instance);
      forgetDead(instance);
      if (byKey?.size === 0) {
        byNode.delete(instance.node);
      }
      const bound = kept?.bound;
      if (bound !== undefined) {
        commits.add((write) => {
          write(bound, undefined);
          return undefined;
        });
      }
      fork(context, Scope.close(own, Exit.void));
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
          const made = instanceOf(dependency);
          if (made === undefined) {
            return Effect.interrupt; // the runtime stopped
          }
          const definition = definitionOf(dependency.node);
          resolved.push({
            declaredAs,
            name: definition.name,
            instance: () => instanceOf(dependency),
            operations: [...definition.operations.keys()],
            refreshes: definition.refresh !== undefined,
            declaresParams: declaresParams(definition),
          });
        }
        return Effect.succeed(resolved);
      });

    // The instances a retry of `instance` restarts, read in the retry's job. A dependency is one
    // its declarations name that has an instance: one never made never failed. The walk reaches a
    // dependency only below a node that failed with `DependencyFailed`, whose declarations were
    // already evaluated without a throw.
    const retryFrom = (instance: Instance<unknown>): ReadonlyArray<Instance<unknown>> =>
      retryTargets(
        instance,
        (each) => each.fault(),
        (each) => {
          const named = instances.get(each)?.named;
          if (named === undefined) {
            return [];
          }
          return declaredBy(named).flatMap(([, dependency]) => {
            const made = byNode.get(dependency.node)?.get(dependency.text);
            return made === undefined ? [] : [made];
          });
        }
      );

    // A class and key's handle, made on its first `handle` and answered for every later one while
    // someone holds it. It makes no instance: it reads the one its key has, if any. The cache is
    // read again by the text of the read that named it, which a key read twice through a getter
    // can make differ from the text `handle` looked up.
    const handleOf = (instance: Named): AnyHandle => {
      const cached = keptAt(instance);
      if (cached !== undefined) {
        return cached.handle;
      }
      const first = firstParamsOf(instance);
      // A stopped runtime still holds the instances it made, so a handle taken after `stop` reads
      // the key's instance when it has one, and the stopped state only when it has none.
      const made = byNode.get(instance.node)?.get(instance.text);
      const kept: Kept =
        closing !== undefined && made === undefined
          ? { handle: stoppedHandle(instance, first), instance, bound: undefined, first }
          : follow(instance, first);
      remember(instance, kept);
      return kept.handle;
    };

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
      const answered =
        handles.get(node)?.get(text)?.deref() ?? handleOf(named(node as AnyNode, key[0]));
      // Every handle is made from its class's own definition: its instance answers `A`, its params
      // are `P`, its operations are the declared ones, and it has a `refresh` exactly when `R` is a
      // refresh. Each failure it answers or holds is one its acquire, a call's body or the refresh
      // body ended in, kept as a `Failed`, so `E`, each operation's failure and `R`'s type them;
      // anything else it died of is a `Defect`. A stopped handle answers no value.
      // Its value is the class's instance, `I`, constructed for each incarnation, which may fail
      // with `NodeConstructionFailed` when the class declares a member.
      return answered as Handle<I, E, Ops, P, R, V>;
    };

    // Post each dispose before interrupting its unstarted acquire and body: its observer can post Settled
    // synchronously, which must land behind Dispose so readers answer Stopped. Started bodies are
    // interrupted by their close fibers, so no author cleanup runs on this stack. Every dispose is
    // posted before the scope closes in its own fiber, which a waiting caller cannot interrupt.
    const begin = (): Fiber.Fiber<void> => {
      channels.stop();
      for (const { instance } of instances.values()) {
        // A dispose posts its intent as it starts, so every one is posted when the loop ends.
        Effect.runForkWith(context)(instance.dispose);
        instance.interruptUnstarted();
      }
      // The workflow runs end before the scope closes, and the events stop once it has closed, so
      // the ends both emit are read.
      return Effect.runForkWith(context)(
        Effect.ensuring(
          Effect.andThen(workflows.stop, Scope.close(scope, Exit.void)),
          Effect.sync(() => {
            events.stop();
            stopped = true;
          })
        )
      );
    };
    const stop: Effect.Effect<void> = Effect.gen(function* () {
      closing ??= begin();
      yield* Fiber.await(closing);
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
      inspect: () => (closing !== undefined ? [] : inspect([...instances.values()])),
      [nodeAtKey]: (ordinal) => {
        for (const entry of instances.values()) {
          if (entry.ordinal === ordinal) {
            return entry.named.node;
          }
        }
        return undefined;
      },
    };
    return runtime;
  });

/**
 * Starts a runtime and its scheduler in the caller's context. A defect that no call answers, such
 * as a live body's, a finalizer's, or a throwing Sorus watcher's, is logged at the error level
 * through the loggers of that context, so the app's logger sees it and nothing throws at the host.
 * The line is annotated with the runtime's id and, for a defect a node's work reported, the node,
 * the instance's ordinal and the incarnation, under the names the work's spans carry.
 */
export const start = (options: RuntimeOptions): Effect.Effect<Runtime> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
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
    return yield* makeRuntime({ ...options, scheduler, id });
  });
