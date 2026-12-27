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
import { type Context, type Duration, Effect, type Fiber, type Scope, type Tracer } from "effect";
import type { ErasedViews } from "../dependency";
import type { Mint } from "../kernel/cell";
import type { Scheduler } from "../kernel/scheduler";
import type { Canonical } from "../key";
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
  aimedParamsOf,
  busyBoxOf,
  type InstanceState,
  landedBoxOf,
  makeInstanceState,
  newId,
  paramsOf,
  refreshBoxOf,
  revisionBoxOf,
  stateOf,
} from "./instanceState";
import { type Commits, InstanceJobs } from "./job";
import { offOwnLane } from "./ownLane";
import type { Projection } from "./projection";
import { type Aim, refreshRequest, routeRefresh } from "./refreshRouting";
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
  /** Whether a defect of the acquire is replaced by one that names only the node and the body. */
  readonly opaqueAcquire?: boolean;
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
  /** The views a replaced node holds when it resolves no dependencies; see `Definition`. */
  readonly withoutDependencies?: ErasedViews;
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
   * Told `true` as the instance's cell leaves `Empty`, and `false` as it comes back to rest there:
   * the runtime keeps a resident instance, and lets one at rest go with its key's last holder.
   */
  readonly resident?: (resident: boolean) => void;
  /**
   * The close fibers running now, the runtime's one set shared by every instance it made: each
   * close adds its fiber as it starts and removes it as it ends, so whoever owns the set waits
   * for every close by waiting for it to empty.
   */
  readonly closes: Set<Fiber.Fiber<void>>;
  /**
   * Answers a job id no earlier job had: the runtime's one count, shared by every instance it
   * made, so a job id, and the incarnation named by the job that acquired it, names one piece of
   * work in the whole runtime.
   */
  readonly mint: Mint;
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
  /** The params the newest refresh in flight aims at, else `params`, written with `state`. */
  readonly aimedParams: Computed<unknown>;
  /** Where the instance's refreshes stand, written in the same job's update as `state`. */
  readonly refreshState: Computed<RefreshState>;
  /** Whether an attempt or an admitted call is in flight, written in the same job's update. */
  readonly busy: Computed<boolean>;
  /** When the value the instance holds last landed, written in the same job's update. */
  readonly landedAt: Computed<number | undefined>;
  /** How many values and Journal stages have landed, written in the same job's update. */
  readonly revision: Computed<number>;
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
   * has been stepped; the closes it orders join the close set the instance was made with, which
   * is what waits for them.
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
  readonly refreshRequest: (params: Aim, parent: Tracer.AnySpan | undefined) => Request<void>;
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
  readonly refresh: (params: Aim) => Effect.Effect<void, ReadError>;
  /**
   * Refreshes as `refresh` does, pinned to `incarnation` as `callPinned` is: once that incarnation
   * is closing or ended, the refresh answers `Interrupted` with `Evicted`.
   */
  readonly refreshPinned: (incarnation: number, params: Aim) => Effect.Effect<void, ReadError>;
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

  get aimedParams(): Computed<unknown> {
    return aimedParamsOf(this.#shared);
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

  get revision(): Computed<number> {
    return revisionBoxOf(this.#shared);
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
    this.#jobs.apply({ _tag: "Retry", waiter: newId(this.#shared) }, commits);
  }

  fault(): Fault | undefined {
    const { phase } = this.#shared.cell;
    return phase._tag === "Failed" ? asFault(phase.failure) : undefined;
  }

  get dispose(): Effect.Effect<void> {
    return this.#jobs.stepped({ _tag: "Dispose" });
  }

  call(name: string, input: Canonical): Effect.Effect<unknown, ReadError> {
    return offOwnLane(
      this,
      `operation ${name}`,
      withCallerSpan((parent) => Effect.callback(this.callRequest(name, input, parent)))
    );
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
    return offOwnLane(
      this,
      `operation ${name}`,
      withCallerSpan((parent) =>
        Effect.callback(place(this.#shared, this.#jobs, name, input, parent, incarnation))
      )
    );
  }

  interruptUnstarted(): void {
    interruptUnstarted(this.#shared);
  }

  refresh(aimed: Aim): Effect.Effect<void, ReadError> {
    return offOwnLane(
      this,
      "a refresh",
      withCallerSpan((parent) => Effect.callback(this.refreshRequest(aimed, parent)))
    );
  }

  refreshRequest(aimed: Aim, parent: Tracer.AnySpan | undefined): Request<void> {
    return refreshRequest(this.#shared, this.#jobs, aimed, parent);
  }

  refreshPinned(incarnation: number, aimed: Aim): Effect.Effect<void, ReadError> {
    return offOwnLane(
      this,
      "a refresh",
      routeRefresh(this.#shared, this.#jobs, aimed, incarnation)
    );
  }

  inspect(): InstanceReading {
    return readInstance(this.#shared, this.#shared.options);
  }
}

/**
 * Makes an instance that forks its work in `context` and adds its close fibers to
 * `options.closes`. It holds no scope: whoever owns the set disposes the instance and waits for
 * the set to empty.
 */
export const newInstance = <A, E>(
  options: InstanceOptions<A, E>,
  context: Context.Context<never>
): Instance<A> => {
  const shared = makeInstanceState(options, context);
  const jobs = new InstanceJobs(shared);
  watchValidity(shared, jobs);
  const instance = new LiveInstance(shared, jobs);
  shared.self = instance;
  return instance;
};
