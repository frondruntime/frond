// The state one instance's parts share: what is fixed when the instance is made, the Sorus boxes
// its projection is written to, and the fields its jobs change. The job interpreter, the
// incarnation lifecycle, the lane's calls, the requests, and the refresh routing all read and write
// this one record, each field at the moment its part needs it, so no part keeps a copy that could
// go stale.
import { Box, Computed, type Realm, type Write } from "@frondruntime/sorus-effect";
import { Clock, Context, Effect, type Fiber, type Tracer } from "effect";
import { type Admission, deserted, newestOf } from "../kernel/admission";
import { type Call, type Cell, emptyCell, type Intent, type Phase } from "../kernel/cell";
import { demandOf } from "../kernel/demand";
import type { Scheduler } from "../kernel/scheduler";
import { hasValue } from "../kernel/value";
import { type Canonical, noValue } from "../key";
import { type OperationDefinition, refreshName } from "../node";
import type { NodeBase } from "../nodeBase";
import type { RefreshState } from "../refresh";
import {
  current,
  sameValidity,
  staticValidity,
  type ValidityRule,
  type ValidityState,
} from "../validity";
import { type Linked, type ReadError, sameFaultAs } from "./answer";
import type { Running } from "./call";
import { type Channels, makeChannels } from "./channels";
import { silentTrace, type Trace } from "./events";
import type { Incarnation, Link } from "./incarnation";
import type { Instance, InstanceOptions } from "./instance";
import type { Jobs } from "./job";
import { type Projection, project, sameProjection } from "./projection";
import { type InstanceReports, noReports, type Occurrence } from "./reports";
import { noSpans, type Spans } from "./spans";
import type { CallStage } from "./stage";

/** A call body's stage, and where the body ran once it ended. */
export interface StagedCall {
  readonly stage: CallStage;
  /** The call's declared name, which its end event carries. */
  readonly call: string;
  ended: Occurrence | undefined;
}

/** One instance's shared state; see the module comment. */
export interface InstanceState<A> {
  /** What the instance was made from. */
  readonly options: InstanceOptions<A, unknown>;
  /** The instance this state is the state of, set once it is made; its node instances call it. */
  self: Instance<A> | undefined;
  /** The host's realm; the boxes are made in it, and every write goes through `Realm.update`. */
  readonly realm: Realm;
  readonly scheduler: Scheduler;
  /** The context the instance was made in; every fiber it forks runs in it. */
  readonly context: Context.Context<never>;
  /** The runtime's channels, which the instance's bodies publish and subscribe on. */
  readonly channels: Channels;
  /** Where the instance's work emits its events. */
  readonly trace: Trace;
  /** What wraps the instance's work in its spans. */
  readonly spans: Spans;
  /** How the instance's work files its reports where it ends. */
  readonly reports: InstanceReports;
  /** Reads the kernel's `unknown` as the instance's own value. */
  /** Reads the kernel's `unknown` as the node instance it holds, which holds the result. */
  readonly asValue: (value: unknown) => NodeBase<A>;
  /** The node's operations, by the name a call names; empty when it declares none. */
  readonly operations: ReadonlyMap<string, OperationDefinition<A>>;
  /**
   * The state box: the projection, written once per job before any reader resumes. It and the
   * boxes below are each made on first use by its accessor, such as `stateOf`, from the fields
   * the last job left, so an instance nobody watches keeps none; until then each is `undefined`.
   */
  stateBox: Box<Projection<NodeBase<A>>> | undefined;
  paramsBox: Box<Canonical> | undefined;
  /** The params a consumer reads, derived from `paramsBox`. */
  paramsState: Computed<unknown> | undefined;
  refreshBox: Box<RefreshState> | undefined;
  /** Whether an attempt or an admitted call is in flight, written from the cell by each job. */
  busyBox: Box<boolean> | undefined;
  /** When the value the instance holds last landed; `undefined` while it holds none. */
  landedBox: Box<number | undefined> | undefined;
  /** The clock the instance stamps its landings with: the one of the context it was made in. */
  readonly clock: Clock.Clock;
  /** How the node's value goes stale. */
  readonly rule: ValidityRule;
  /** Whether the value the instance holds is current, written from `staleAt` by each job. */
  validityBox: Box<ValidityState> | undefined;
  /** When the value the instance holds went stale; none while it is current. */
  staleAt: number | undefined;
  /**
   * The cell's job count when the value was last marked stale: a refresh running since an earlier
   * job fetched before the mark, so its landing leaves the value stale.
   */
  markedJob: number;
  /** When a refresh of a stale value last failed, holding the next until it lifts; none if none. */
  heldAt: number | undefined;
  /**
   * When the value was last made current, by a landing or an operation's `confirm`: a
   * time-bound value's `staleAfter` counts from it. None while no value has landed.
   */
  currentFrom: number | undefined;
  /** How many times the value has been marked stale, so a `confirm` knows a later mark. */
  staleMarks: number;
  /**
   * The operation calls whose body marked the value current, by job, each with `staleMarks` as
   * it marked, applied as the call lands.
   */
  currentMarks: Map<number, number> | undefined;
  /** Whether anything watches the instance's state, noted only for a node that may go stale. */
  watching: boolean;
  cell: Cell;
  current: Incarnation | undefined;
  /** The incarnation that has not ended yet; its links cascade until it does. */
  unended: Incarnation | undefined;
  running: Running | undefined;
  /**
   * The stage each call body writes into, by the job that runs it, from the body's first
   * `ctx.update` until its settle lands or drops it, with where the body ran once it ended, so a
   * landing that throws files its report there.
   */
  callStages: Map<number, StagedCall> | undefined;
  /** The instance's params: those of the value it holds, or else those its next acquire takes. */
  params: Canonical;
  /** How the last refresh to end in the current incarnation ended; `Settled` once it ends. */
  lastRefresh: RefreshState;
  /** The stamp of the instance's last landing, kept across incarnations; none before the first. */
  landed: number | undefined;
  nextWaiter: number;
  nextCaller: number;
  // Each table and set below is made on its first entry, so an instance at rest keeps none: none
  // is `undefined` until then.
  waiting: Map<number, (answer: Effect.Effect<Linked<NodeBase<A>>, ReadError>) => void> | undefined;
  calling: Map<number, Caller> | undefined;
  closes: Set<Fiber.Fiber<void>> | undefined;
  /** The dependent incarnations linked to this instance, kept until each has ended and closed. */
  dependents: Set<Link> | undefined;
  /**
   * Where a request that meets the instance destroyed goes on; none for an instance made without
   * a successor, which nothing destroys.
   */
  readonly onward: Onward<A> | undefined;
  /**
   * Whether an evict met the instance since its last acquire, cleared when the next begins. Stored,
   * since the cell cannot tell an evict's close from a withdrawn acquire's.
   */
  evicted: boolean;
  /** Whether the instance is destroyed, set once, in the job that destroys it. */
  gone: boolean;
}

/**
 * How a read, an unpinned call or an unpinned refresh that meets a destroyed instance goes on to
 * the instance its key names now, made if there is none, or answers `Stopped` once there can be
 * none. A pinned call or refresh does not go on: its incarnation has ended, so it answers `Evicted`
 * where it is.
 */
export interface Onward<A> {
  readonly read: (link?: Link) => Effect.Effect<Linked<NodeBase<A>>, ReadError>;
  readonly call: (name: string, input: Canonical) => Effect.Effect<unknown, ReadError>;
  readonly refresh: (aimed: Canonical | undefined) => Effect.Effect<void, ReadError>;
}

const stopped: Effect.Effect<never, ReadError> = Effect.fail({
  _tag: "Interrupted",
  reason: "Stopped",
});

// Goes on to the instance its key names now, reading it through `successor` at each request, with
// methods written once for every instance.
class GoingOn<A> implements Onward<A> {
  readonly #successor: () => Instance<A> | undefined;

  constructor(successor: () => Instance<A> | undefined) {
    this.#successor = successor;
  }

  #toNext<X>(
    then: (next: Instance<A>) => Effect.Effect<X, ReadError>
  ): Effect.Effect<X, ReadError> {
    return Effect.suspend(() => {
      const next = this.#successor();
      return next === undefined ? stopped : then(next);
    });
  }

  // The answer names the instance that gave it, so a dependent's pinned view reaches that one.
  read(link?: Link): Effect.Effect<Linked<NodeBase<A>>, ReadError> {
    return this.#toNext((next) =>
      Effect.map(next.readLinked(link), (linked) =>
        linked.at === undefined ? { ...linked, at: next as Instance<unknown> } : linked
      )
    );
  }

  call(name: string, input: Canonical): Effect.Effect<unknown, ReadError> {
    return this.#toNext((next) => next.call(name, input));
  }

  refresh(aimed: Canonical | undefined): Effect.Effect<void, ReadError> {
    return this.#toNext((next) => next.refresh(aimed));
  }
}

/**
 * Hands a defect no call answers to the scheduler's reporter, placed at the incarnation it was
 * found in.
 */
export const reportDefect = <A>(
  shared: InstanceState<A>,
  defect: unknown,
  incarnation: number
): void => {
  shared.scheduler.report(defect, shared.options.where?.(incarnation));
};

/**
 * Whether the instance is destroyed: one a runtime made, whose incarnation an evict ended, and
 * whose cell then came back to `Empty` with nothing waiting. The runtime has forgotten it in that
 * job, and nothing steps it again but a pinned call, which answers at once.
 */
export const destroyed = <A>(shared: InstanceState<A>): boolean => shared.gone;

/**
 * A caller still waiting: how it is answered, and the span that was current where it made its
 * call, which the call's body span hangs off when this caller placed it.
 */
export interface Caller {
  readonly resume: (answer: Effect.Effect<unknown, ReadError>) => void;
  readonly parent: Tracer.AnySpan | undefined;
}

export const settled: RefreshState = { _tag: "Settled" };
export const refreshing: RefreshState = { _tag: "Running" };

const sameRefreshState = (left: RefreshState, right: RefreshState): boolean => {
  switch (left._tag) {
    case "Failed":
    case "Defect":
      return sameFaultAs(left, right);
    default:
      return left._tag === right._tag;
  }
};

// The kernel holds an `unknown`; the only value a cell ever holds is the node instance its acquire
// constructed.
const asValue = <A>(value: unknown): NodeBase<A> => value as NodeBase<A>;

/** The projection the state box holds, from the cell. */
export const projectionOf = <A>(shared: InstanceState<A>): Projection<NodeBase<A>> =>
  project(shared.cell.phase, shared.asValue);

/** Where the instance's refreshes stand: running while one is in flight, else how the last ended. */
export const refreshStateOf = <A>(shared: InstanceState<A>): RefreshState =>
  newestRefresh(shared.cell.phase) === undefined ? shared.lastRefresh : refreshing;

/**
 * Whether work is in flight on a phase: an acquire, a running call, or demand waiting through a
 * close, whose readers and queued calls the next acquire serves. Derived, never stored.
 */
export const busyOf = <A>(shared: InstanceState<A>): boolean => {
  const { cell } = shared;
  return cell.phase._tag === "Acquiring" || cell.phase._tag === "Running" || demandOf(cell) > 0;
};

/** When the value the instance holds landed; none while it holds none. */
export const landedAtOf = <A>(shared: InstanceState<A>): number | undefined =>
  hasValue(shared.cell.phase) ? shared.landed : undefined;

/** The validity state the instance's box holds. */
export const validityOf = <A>(shared: InstanceState<A>): ValidityState =>
  shared.staleAt !== undefined && hasValue(shared.cell.phase)
    ? { _tag: "Stale", staleAt: shared.staleAt }
    : current;

// Each accessor makes its box on first use, holding what the last job's write would have: every
// field it derives from changes only inside a job, which writes each box made by then as it ends.

export const stateOf = <A>(shared: InstanceState<A>): Box<Projection<NodeBase<A>>> => {
  shared.stateBox ??= Box.make(shared.realm, projectionOf(shared), { equals: sameProjection });
  return shared.stateBox;
};

const sameParams = (left: Canonical, right: Canonical): boolean => left.text === right.text;

export const paramsBoxOf = <A>(shared: InstanceState<A>): Box<Canonical> => {
  shared.paramsBox ??= Box.make(shared.realm, shared.params, { equals: sameParams });
  return shared.paramsBox;
};

export const paramsOf = <A>(shared: InstanceState<A>): Computed<unknown> => {
  if (shared.paramsState === undefined) {
    const box = paramsBoxOf(shared);
    shared.paramsState = Computed.make(shared.realm, (read) => read(box).value);
  }
  return shared.paramsState;
};

export const refreshBoxOf = <A>(shared: InstanceState<A>): Box<RefreshState> => {
  shared.refreshBox ??= Box.make(shared.realm, refreshStateOf(shared), {
    equals: sameRefreshState,
  });
  return shared.refreshBox;
};

export const busyBoxOf = <A>(shared: InstanceState<A>): Box<boolean> => {
  shared.busyBox ??= Box.make(shared.realm, busyOf(shared));
  return shared.busyBox;
};

export const landedBoxOf = <A>(shared: InstanceState<A>): Box<number | undefined> => {
  shared.landedBox ??= Box.make(shared.realm, landedAtOf(shared));
  return shared.landedBox;
};

export const validityBoxOf = <A>(shared: InstanceState<A>): Box<ValidityState> => {
  shared.validityBox ??= Box.make(shared.realm, validityOf(shared), { equals: sameValidity });
  return shared.validityBox;
};

/** Writes each box made so far from the fields the job left; see the accessors above. */
export const commitBoxes = <A>(shared: InstanceState<A>, write: Write): void => {
  if (shared.stateBox !== undefined) {
    write(shared.stateBox, projectionOf(shared));
  }
  if (shared.paramsBox !== undefined) {
    write(shared.paramsBox, shared.params);
  }
  if (shared.refreshBox !== undefined) {
    write(shared.refreshBox, refreshStateOf(shared));
  }
  if (shared.busyBox !== undefined) {
    write(shared.busyBox, busyOf(shared));
  }
  if (shared.landedBox !== undefined) {
    write(shared.landedBox, landedAtOf(shared));
  }
  if (shared.validityBox !== undefined) {
    write(shared.validityBox, validityOf(shared));
  }
};

/** Makes an instance's shared state in the context `context`, its cell `Empty`. */
export const makeInstanceState = <A, E>(
  options: InstanceOptions<A, E>,
  context: Context.Context<never>
): InstanceState<A> => {
  const { realm, scheduler } = options;
  const first = options.params ?? noValue;
  return {
    options,
    self: undefined,
    realm,
    scheduler,
    context,
    channels: options.channels ?? makeChannels(context),
    trace: options.trace ?? silentTrace,
    spans: options.spans ?? noSpans,
    reports: options.reports ?? noReports,
    asValue: asValue<A>,
    operations: options.operations ?? new Map<string, OperationDefinition<A>>(),
    stateBox: undefined,
    paramsBox: undefined,
    paramsState: undefined,
    refreshBox: undefined,
    busyBox: undefined,
    landedBox: undefined,
    clock: Context.get(context, Clock.Clock),
    rule: options.resultValidity ?? staticValidity,
    validityBox: undefined,
    staleAt: undefined,
    heldAt: undefined,
    currentFrom: undefined,
    staleMarks: 0,
    currentMarks: undefined,
    markedJob: 0,
    watching: false,
    cell: emptyCell,
    current: undefined,
    unended: undefined,
    running: undefined,
    callStages: undefined,
    params: first,
    lastRefresh: settled,
    landed: undefined,
    nextWaiter: 0,
    nextCaller: 0,
    waiting: undefined,
    calling: undefined,
    closes: undefined,
    dependents: undefined,
    onward: options.successor === undefined ? undefined : new GoingOn(options.successor),
    evicted: false,
    gone: false,
  };
};

/** Registers a new reader that is answered through `resume`, and answers its id. */
export const addWaiter = <A>(
  shared: InstanceState<A>,
  resume: (answer: Effect.Effect<Linked<NodeBase<A>>, ReadError>) => void
): number => {
  shared.nextWaiter += 1;
  shared.waiting ??= new Map();
  shared.waiting.set(shared.nextWaiter, resume);
  return shared.nextWaiter;
};

/** Withdraws the demand of a reader still waiting; an answered reader has left, so none is. */
export const withdrawWaiter = <A>(
  shared: InstanceState<A>,
  jobs: Pick<Jobs, "post">,
  waiter: number
): void => {
  if (shared.waiting?.delete(waiter) === true) {
    jobs.post({ _tag: "Withdraw", waiter });
  }
};

/**
 * Registers a new caller that is answered through `resume`, and builds the call it places: the
 * caller is the call's placer, so the call takes the caller's id. A pinned call carries its
 * incarnation.
 */
export const addCall = <A>(
  shared: InstanceState<A>,
  caller: Caller,
  name: string,
  taken: Canonical,
  admission: Admission,
  incarnation: number | undefined
): Extract<Intent, { readonly _tag: "Call" }> => {
  shared.nextCaller += 1;
  const id = shared.nextCaller;
  shared.calling ??= new Map();
  shared.calling.set(id, caller);
  return {
    _tag: "Call",
    call: {
      id,
      name,
      text: taken.text,
      input: taken.value,
      admission,
      callers: [id],
      superseded: false,
    },
    ...(incarnation === undefined ? {} : { incarnation }),
  };
};

/** Aborts the call of a caller still waiting; an answered caller has left, so none is. */
export const abortCaller = <A>(
  shared: InstanceState<A>,
  jobs: Pick<Jobs, "post">,
  caller: number
): void => {
  if (shared.calling?.delete(caller) === true) {
    jobs.post({ _tag: "Abort", caller });
  }
};

/**
 * Forks `effect` in `context`. A fork's first turn yields, so its body never runs on the job's
 * stack.
 */
export const fork = <X, Y>(
  context: Context.Context<never>,
  effect: Effect.Effect<X, Y>
): Fiber.Fiber<X, Y> => Effect.runForkWith(context)(Effect.andThen(Effect.yieldNow, effect));

/**
 * The newest refresh a phase holds in flight, the one a `latest` refresh is admitted against: a
 * running refresh every caller left or a newer one superseded is not in flight.
 */
export const newestRefresh = (phase: Phase): Call | undefined =>
  newestOf(
    phase._tag === "Running" ? phase.call : undefined,
    "inbox" in phase ? phase.inbox : [],
    refreshName
  );

/**
 * Stamps a landing with the instance's clock, later than the stamp before it, so two landings in
 * one millisecond still move `landedAt` and wake its watchers.
 */
export const stampLanding = <A>(shared: InstanceState<A>): void => {
  const now = shared.clock.currentTimeMillisUnsafe();
  shared.landed = shared.landed === undefined ? now : Math.max(now, shared.landed + 1);
  // A value that lands is current from the clock's time, not the stamp: the stamp moves on by a
  // millisecond per landing only so its watchers see each one, which must not push `staleAfter`.
  // Whether the value is current is the landing's own call: an acquire's always is, a refresh's
  // is unless a mark came after it began.
  shared.currentFrom = now;
  shared.heldAt = undefined;
};

/**
 * Whether the call that `job` runs may still commit what its body did: it is the lane's running
 * call, not superseded, and some caller still waits on it. A call every caller left was
 * interrupted, and one a newer call superseded is answered `Superseded`, so neither lands its stage
 * nor marks the value current, even when its body succeeded before the interrupt reached it. A
 * refresh is the exception to callers leaving: it serves the value, so reads that found the value
 * stale while it ran count on it landing, or on its failure holding off the next fetch.
 */
export const mayCommit = <A>(shared: InstanceState<A>, job: number): boolean => {
  const { phase } = shared.cell;
  return (
    phase._tag === "Running" &&
    phase.job === job &&
    !phase.call.superseded &&
    (phase.call.name === refreshName || !deserted(phase.call))
  );
};
