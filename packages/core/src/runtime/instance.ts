// One instance: a cell, the Sorus box its projection lives in, and the interpreter that carries out
// the orders each step answers. This module holds what an instance is made from and what it offers,
// and makes one from its parts, which share one record of the instance's state:
//
// - `instanceState.ts`: that record, fixed fields, boxes, and the fields jobs change, and how a
//   waiter or a call is registered on it;
// - `job.ts`: the job interpreter, which steps the cell and carries out its orders;
// - `incarnation.ts`: the incarnation lifecycle, from acquire through dependency links to close;
// - `call.ts`: the bodies of the lane's calls;
// - `request.ts`: a reader's demand and a caller's call, as they are posted;
// - `answer.ts`: how exits and answers cross between the kernel and the Effect face;
// - `refreshRouting.ts`: where a refresh goes, and when its params land.
import type { Computed, Realm } from "@frondruntime/sorus-effect";
import { type Duration, Effect, Fiber, type Scope, type Tracer } from "effect";
import type { Scheduler } from "../kernel/scheduler";
import { type Canonical, noValue } from "../key";
import type {
  ErasedSubscribingContext,
  LiveDefinition,
  OperationDefinition,
  RefreshDefinition,
} from "../node";
import type { NodeBase } from "../nodeBase";
import type { RefreshState } from "../refresh";
import type { ErasedValidity, ValidityRule } from "../validity";
import { asFault, type Fault, type Linked, type ReadError } from "./answer";
import type { Channels } from "./channels";
import type { Trace } from "./events";
import { interruptUnstarted, type Link } from "./incarnation";
import { type InstanceReading, readInstance } from "./inspection";
import {
  busyBoxOf,
  destroyed,
  type InstanceState,
  landedBoxOf,
  makeInstanceState,
  paramsOf,
  refreshBoxOf,
  stateOf,
} from "./instanceState";
import { type Commits, InstanceJobs } from "./job";
import type { Projection } from "./projection";
import { refreshRequest, routeRefresh } from "./refreshRouting";
import type { InstanceReports } from "./reports";
import { demand, place, type Request } from "./request";
import { type Spans, type Where, withCallerSpan } from "./spans";
import { validityFor, watchValidity } from "./validity";

/** A dependency as an incarnation's acquire reads it: its instance and its operations' names. */
export interface ResolvedDependency {
  /** The name the dependent declared the dependency under. */
  readonly declaredAs: string;
  /** The dependency's node name, for `DependencyFailed`. */
  readonly name: string;
  /**
   * The instance the dependency's key names now, made if there is none, or none once the runtime
   * stopped: resolved as the dependent's read registers, so the read and the view it makes reach
   * the instance the read was issued to.
   */
  readonly instance: () => Instance<unknown> | undefined;
  readonly operations: ReadonlyArray<string>;
  /** Whether the dependency declares a refresh, which its view then offers. */
  readonly refreshes: boolean;
  /** Whether the dependency declares params, without which its refresh takes none. */
  readonly declaresParams: boolean;
}

export interface InstanceOptions<A, E> {
  /** The host's realm; the state box is made in it. */
  readonly realm: Realm;
  readonly scheduler: Scheduler;
  /** The frozen copy of the key the instance was named with; absent for a node without one. */
  readonly key?: unknown;
  /**
   * The canonical first params of the node: the runtime passes `noValue` for a node without
   * params, and an instance made without them reads them as `noValue`.
   */
  readonly params?: Canonical;
  /**
   * Opens an incarnation, handed its key and the views of its dependencies. What it adds to its scope is
   * released when the incarnation closes.
   */
  readonly acquire: (ctx: ErasedSubscribingContext) => Effect.Effect<A, E, Scope.Scope>;
  /** How long a close may run before it is given up on; no limit when absent. */
  readonly closeTimeout?: Duration.Duration;
  /**
   * The node class constructed once per incarnation, after its acquire answers, whose instance is
   * the value the incarnation holds; the base `NodeBase` when absent.
   */
  readonly node?: new () => object;
  /** The node's declared name, which its instance reads; `""` when absent. */
  readonly name?: string;
  /** The node's operations, by the name a call names; none when absent. */
  readonly operations?: ReadonlyMap<string, OperationDefinition<A>>;
  /** The node's refresh; absent when it declares none. */
  readonly refresh?: RefreshDefinition<A>;
  /**
   * The instances a retry of this one restarts, read in the job that steps them; the instance
   * alone when absent.
   */
  readonly retryTargets?: () => ReadonlyArray<Instance<unknown>>;
  /** The node's live body; absent when it declares none. */
  readonly live?: LiveDefinition<A>;
  /** How the node's value goes stale; `static` when absent. */
  readonly resultValidity?: ValidityRule;
  /**
   * Resolves the node's dependencies, run in each acquire's fiber before its body; none when
   * absent. It dies on a cycle, and is interrupted once the runtime stops.
   */
  readonly dependencies?: () => Effect.Effect<ReadonlyArray<ResolvedDependency>>;
  /** The runtime's channels; an instance made without them has channels of its own. */
  readonly channels?: Channels;
  /** Where the instance's work emits its events; an instance made without one emits none. */
  readonly trace?: Trace;
  /** What wraps the instance's work in its spans; an instance made without them opens none. */
  readonly spans?: Spans;
  /**
   * The ids a defect the instance reports is placed with; an instance made without them reports
   * its defects with none.
   */
  readonly where?: Where;
  /** How the instance files its reports; an instance made without them files none. */
  readonly reports?: InstanceReports;
  /**
   * Told in the job that destroys the instance, with that job's projection writes, so the runtime
   * forgets it in the same job and commits with it. An instance made with it is destroyed when an
   * evict leaves it `Empty` with nothing waiting and no request held on it; one made without it is
   * never destroyed: its next read acquires again.
   */
  readonly destroyed?: (commits: Commits) => void;
  /**
   * Whether the runtime's `stop` has answered. A job that runs after that still steps and answers
   * its callers, but writes nothing to the realm, which the host may have disposed by then.
   */
  readonly stopped?: () => boolean;
}

export interface Instance<A> {
  /** The committed projection, written once per job before any reader resumes. */
  readonly state: Computed<Projection<NodeBase<A>>>;
  /**
   * The params of the value the instance holds, or else those of its next acquire, written in the
   * same job's update as `state`.
   */
  readonly params: Computed<unknown>;
  /** Where the instance's refreshes stand, written in the same job's update as `state`. */
  readonly refreshState: Computed<RefreshState>;
  /** Whether an attempt or an admitted call is in flight, written in the same job's update. */
  readonly busy: Computed<boolean>;
  /** When the value the instance holds last landed, written in the same job's update. */
  readonly landedAt: Computed<number | undefined>;
  /**
   * The instance's validity, its `invalidate` pinned to `incarnation` when one is given: once that
   * incarnation has ended, it does nothing.
   */
  readonly validity: (incarnation?: number) => ErasedValidity;
  /** Answers the value once the instance is `Ready`, starting an acquire when it is `Idle`. */
  readonly read: Effect.Effect<NodeBase<A>, ReadError>;
  /**
   * Ends the incarnation: its readers answer `Evicted`, and the next read acquires again. Answers
   * once the evict has been stepped, without waiting for the close it orders.
   */
  readonly evict: Effect.Effect<void>;
  /**
   * Posts one job that steps `Retry` on each instance `targets` answers when the job runs, so the
   * targets are chosen from the cells that job meets and every step commits in its one write.
   * Answers once the job has run, without waiting for an attempt it starts.
   */
  readonly retry: (targets: () => ReadonlyArray<Instance<unknown>>) => Effect.Effect<void>;
  /** Steps `Retry` on the instance inside a job already running, owing its write to `commits`. */
  readonly applyRetry: (commits: Commits) => void;
  /** The failure the instance holds now, read inside a job; none unless it is failed. */
  readonly fault: () => Fault | undefined;
  /**
   * Ends the instance: its readers and every later read answer `Stopped`. Answers once the dispose
   * has been stepped; closing the instance's scope is what waits for its closes.
   */
  readonly dispose: Effect.Effect<void>;
  /**
   * Calls the operation `name` with `input`, in its canonical form, under its admission: answers
   * its body's value, or why the call ended without one.
   */
  readonly call: (name: string, input: Canonical) => Effect.Effect<unknown, ReadError>;
  /**
   * A read as `read` makes one, to be issued with `requestOn`, linking the dependent incarnation in
   * the read's demand job, and answering the incarnation that held the value too.
   */
  readonly readRequest: (link?: Link) => Request<Linked<NodeBase<A>>>;
  /** A call as `call` makes one, to be issued with `requestOn`; its body's span hangs off `parent`. */
  readonly callRequest: (
    name: string,
    input: Canonical,
    parent: Tracer.AnySpan | undefined
  ) => Request<unknown>;
  /** A refresh as `refresh` makes one, to be issued with `requestOn`, hanging off `parent`. */
  readonly refreshRequest: (
    params: Canonical | undefined,
    parent: Tracer.AnySpan | undefined
  ) => Request<void>;
  /**
   * Calls as `call` does, pinned to `incarnation`: once that incarnation is closing or ended, the
   * call answers `Interrupted` with `Evicted` at once.
   */
  readonly callPinned: (
    incarnation: number,
    name: string,
    input: Canonical
  ) => Effect.Effect<unknown, ReadError>;
  /**
   * Interrupts the current acquire and the running call, each only if its body has not started,
   * running no author code.
   */
  readonly interruptUnstarted: () => void;
  /**
   * Refreshes with `params`, in their canonical form, or with none at the params in flight:
   * answers once the params it aims at have landed, or why it ended without landing.
   */
  readonly refresh: (params: Canonical | undefined) => Effect.Effect<void, ReadError>;
  /**
   * Refreshes as `refresh` does, pinned to `incarnation` as `callPinned` is: once that incarnation
   * is closing or ended, the refresh answers `Interrupted` with `Evicted`.
   */
  readonly refreshPinned: (
    incarnation: number,
    params: Canonical | undefined
  ) => Effect.Effect<void, ReadError>;
  /** Reads what the instance holds now, running no author code; see `inspection.ts`. */
  readonly inspect: () => InstanceReading;
}

// An instance's members, written once on the class: each reaches the instance's parts, which
// share its state record, so an instance holds that record and its job interpreter, not a closure
// per member. Each Effect is made on each use; running one posts its intent each time.
class LiveInstance<A> implements Instance<A> {
  readonly #shared: InstanceState<A>;
  readonly #jobs: InstanceJobs<A>;

  constructor(shared: InstanceState<A>, jobs: InstanceJobs<A>) {
    this.#shared = shared;
    this.#jobs = jobs;
  }

  get state(): Computed<Projection<NodeBase<A>>> {
    return stateOf(this.#shared);
  }

  get params(): Computed<unknown> {
    return paramsOf(this.#shared);
  }

  get refreshState(): Computed<RefreshState> {
    return refreshBoxOf(this.#shared);
  }

  get busy(): Computed<boolean> {
    return busyBoxOf(this.#shared);
  }

  get landedAt(): Computed<number | undefined> {
    return landedBoxOf(this.#shared);
  }

  validity(incarnation?: number): ErasedValidity {
    return validityFor(this.#shared, this.#jobs, incarnation);
  }

  get read(): Effect.Effect<NodeBase<A>, ReadError> {
    return Effect.map(Effect.callback(demand(this.#shared, this.#jobs)), (linked) => linked.value);
  }

  get evict(): Effect.Effect<void> {
    return this.#jobs.stepped({ _tag: "Evict", reason: "Evicted" });
  }

  retry(targets: () => ReadonlyArray<Instance<unknown>>): Effect.Effect<void> {
    return Effect.callback<void>((resume) => {
      this.#jobs.postSteps(
        "Retry",
        (commits) => {
          for (const target of targets()) {
            target.applyRetry(commits);
          }
        },
        () => resume(Effect.void)
      );
    });
  }

  applyRetry(commits: Commits): void {
    this.#jobs.apply({ _tag: "Retry" }, commits);
  }

  fault(): Fault | undefined {
    const { phase } = this.#shared.cell;
    return phase._tag === "Failed" ? asFault(phase.failure) : undefined;
  }

  get dispose(): Effect.Effect<void> {
    return this.#jobs.stepped({ _tag: "Dispose" });
  }

  call(name: string, input: Canonical): Effect.Effect<unknown, ReadError> {
    return withCallerSpan((parent) => Effect.callback(this.callRequest(name, input, parent)));
  }

  readRequest(link?: Link): Request<Linked<NodeBase<A>>> {
    return demand(this.#shared, this.#jobs, link);
  }

  callRequest(
    name: string,
    input: Canonical,
    parent: Tracer.AnySpan | undefined
  ): Request<unknown> {
    return place(this.#shared, this.#jobs, name, input, parent);
  }

  callPinned(
    incarnation: number,
    name: string,
    input: Canonical
  ): Effect.Effect<unknown, ReadError> {
    return withCallerSpan((parent) =>
      Effect.callback(place(this.#shared, this.#jobs, name, input, parent, incarnation))
    );
  }

  interruptUnstarted(): void {
    interruptUnstarted(this.#shared);
  }

  refresh(aimed: Canonical | undefined): Effect.Effect<void, ReadError> {
    return withCallerSpan((parent) => Effect.callback(this.refreshRequest(aimed, parent)));
  }

  refreshRequest(aimed: Canonical | undefined, parent: Tracer.AnySpan | undefined): Request<void> {
    return refreshRequest(this.#shared, this.#jobs, aimed, parent);
  }

  refreshPinned(incarnation: number, aimed: Canonical | undefined): Effect.Effect<void, ReadError> {
    return routeRefresh(this.#shared, this.#jobs, aimed, incarnation);
  }

  inspect(): InstanceReading {
    return readInstance(this.#shared, this.#shared.options);
  }
}

/**
 * Makes an instance in the caller's scope. Closing that scope disposes it and waits for every
 * close it ordered, so no acquire's finalizer outlives the scope.
 */
export const makeInstance = <A, E>(
  options: InstanceOptions<A, E>
): Effect.Effect<Instance<A>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const shared = makeInstanceState(options, context);
    // A handle still bound to the destroyed instance reads it, so its params go back to the key's
    // first, as the key's next instance starts with them.
    const { destroyed: forget } = options;
    const jobs = new InstanceJobs(
      shared,
      forget === undefined
        ? undefined
        : (commits) => {
            shared.params = options.params ?? noValue;
            forget(commits);
          }
    );
    yield* watchValidity(shared, jobs);
    const instance = new LiveInstance(shared, jobs);
    shared.self = instance;

    // The dispose job starts every close the instance still owes, so once it has run, `closes`
    // holds each one: the finalizer waits for its own job and its own closes, nothing wider. A
    // destroyed instance owes none, and is left undisposed, so a pinned call that still meets it
    // answers `Evicted`, as its ended incarnation does, rather than `Stopped`.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (!destroyed(shared)) {
          yield* instance.dispose;
        }
        yield* Effect.forEach([...(shared.closes ?? [])], Fiber.await, { discard: true });
      })
    );
    return instance;
  });
