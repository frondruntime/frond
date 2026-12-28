// The state one instance's parts share: what is fixed when the instance is made, the Sorus boxes
// its projection is written to, and the fields its jobs change. The job interpreter, the
// incarnation lifecycle, the lane's calls, the requests, and the refresh routing all read and write
// this one record, each field at the moment its part needs it, so no part keeps a copy that could
// go stale.
import { Atom, Box, Computed, type Realm, type Write } from "@frondruntime/sorus-effect";
import {
  Clock,
  Context,
  Effect,
  Scheduler as EffectScheduler,
  type Fiber,
  type Tracer,
} from "effect";
import { type Admission, newestOf } from "../kernel/admission";
import {
  type Call,
  type Cell,
  emptyCell,
  type Intent,
  type Phase,
  type WaiterAnswer,
} from "../kernel/cell";
import { demandOf } from "../kernel/demand";
import type { Scheduler } from "../kernel/scheduler";
import type { Validity } from "../kernel/validity";
import { hasValue } from "../kernel/value";
import { noWaiters, waitersOf } from "../kernel/waiters";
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
import { type Channels, makeChannels } from "./channels";
import { silentTrace, type Trace } from "./events";
import type { Incarnation, Link } from "./incarnation";
import type { Instance, InstanceOptions } from "./instance";
import type { Jobs } from "./job";
import { type Projection, project, sameProjection } from "./projection";
import { type InstanceReports, noReports, type Occurrence } from "./reports";
import { noSpans, type Spans } from "./spans";
import type { CallStage } from "./stage";

/**
 * One running call, from the `Run` that starts its body until the call ends, at its settle or as
 * its close gives up on it at the limit: how to reach its body, and what the body holds back until
 * then. It says nothing of what the call does next; that is the cell's.
 */
export interface CallRecord {
  /** The fiber running the call's body. */
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  /** Whether the body has entered author code, so an interrupt must not run on a job's stack. */
  bodyStarted: boolean;
  /** A refresh body's stage, opened at its first `ctx.update`. */
  stage: CallStage | undefined;
  /** The stages an operation body opened directly with `Journal.stage` and has not closed. */
  readonly blocks: Set<CallStage>;
  /**
   * The throw of a recipe as its stage replayed, while shown over a newer value or as it landed:
   * it owns the call's answer, a defect, even when a timeout replaced the body's.
   */
  replayed: { readonly failure: unknown } | undefined;
  /** The call's declared name, which its end event carries. */
  readonly call: string;
  /** The incarnation the call runs on. */
  readonly incarnation: number;
  /** The span the body ran in, which its report names. */
  span: Tracer.AnySpan | undefined;
}

/** Where the call on `job` that `record` holds ran, which its reports name. */
export const callAt = (record: CallRecord, job: number): Occurrence => ({
  kind: "call",
  job,
  call: record.call,
  run: null,
  incarnation: record.incarnation,
  span: record.span,
});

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
  /** How many times a value or a Journal stage has landed on the instance, made on first use. */
  revisionBox: Box<number> | undefined;
  /** The params the newest refresh in flight aims at, else the instance's own, made on first use. */
  aimedBox: Box<Canonical> | undefined;
  /** The params a consumer reads as aimed at, derived from `aimedBox`. */
  aimedState: Computed<unknown> | undefined;
  /** The clock the instance stamps its landings with: the one of the context it was made in. */
  readonly clock: Clock.Clock;
  /** How the node's value goes stale. */
  readonly rule: ValidityRule;
  /** The observable validity projection, made on first use. */
  validityProjection: ValidityProjection | undefined;
  /** The incarnation with an automatic refresh posted but not yet placed in the lane. */
  postedRefresh: number | undefined;
  /** Whether anything watches the instance's state, noted only for a node that may go stale. */
  watching: boolean;
  cell: Cell;
  /**
   * The incarnation the instance holds, from its acquire's start until it has both ended and
   * closed; whether it has ended is its lifetime's, and whether it has closed its latch's. A failed
   * acquire's incarnation closes first and is held until it ends; any other ends first.
   */
  current: Incarnation | undefined;
  /**
   * The record of each running call, by the job that runs it, made as its body is forked and
   * removed as the call ends; made on its first entry, `undefined` until then.
   */
  calls: Map<number, CallRecord> | undefined;
  /** The instance's params: those of the value it holds, or else those its next acquire takes. */
  params: Canonical;
  /** How the last refresh to end in the current incarnation ended; `Settled` once it ends. */
  lastRefresh: RefreshState;
  /** The stamp of the instance's last landing, kept across incarnations; none before the first. */
  landed: number | undefined;
  /**
   * How many values and Journal stages have landed on the instance: each acquire and refresh that
   * lands, and each root stage an operation's journal lands. It never goes back, an evict
   * included, so a number read once is never read again for the same instance.
   */
  revision: number;
  /** The last id a waiter or caller took: one counter, so no two of either share an id. */
  nextId: number;
  /**
   * The answer by failure an acquire's settle gave its readers and queued callers with the defect
   * it died of, until one of them hears it, or the job posted behind those answers logs it.
   */
  unheard: WaiterAnswer | undefined;
  // Each table and set below is made on its first entry, so an instance at rest keeps none: none
  // is `undefined` until then.
  waiting: Map<number, (answer: Effect.Effect<Linked<NodeBase<A>>, ReadError>) => void> | undefined;
  calling: Map<number, Caller> | undefined;
  /**
   * The function each refresh handed one computes its params with from the params that landed,
   * by its call's id, until the call leaves the lane.
   */
  deriving: Map<number, (landed: unknown) => unknown> | undefined;
  /** The params each such refresh computed as its turn came, by its call's id. */
  resolved: Map<number, Canonical> | undefined;
  /** The dependent incarnations linked to this instance, kept until each has ended and closed. */
  dependents: Set<Link> | undefined;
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
 * Whether work is in flight on a phase: an acquire, a running call, a call its incarnation's end
 * left releasing, or demand waiting through a close, whose readers and queued calls the next
 * acquire serves. Derived, never stored.
 */
export const busyOf = <A>(shared: InstanceState<A>): boolean => {
  const { phase } = shared.cell;
  return (
    phase._tag === "Acquiring" ||
    phase._tag === "Running" ||
    ("releasing" in phase && phase.releasing !== undefined) ||
    demandOf(shared.cell) > 0
  );
};

/**
 * The validity of the value the instance holds, which lives with it in the cell; none while it
 * holds none.
 */
export const validityIn = (cell: Cell): Validity | undefined =>
  hasValue(cell.phase) ? cell.phase.validity : undefined;

/** How many times the value the instance holds was marked stale; 0 while it holds none. */
export const marksOf = <A>(shared: InstanceState<A>): number =>
  hasValue(shared.cell.phase) ? shared.cell.phase.marks : 0;

/** When the value the instance holds landed; none while it holds none. */
export const landedAtOf = <A>(shared: InstanceState<A>): number | undefined =>
  hasValue(shared.cell.phase) ? shared.landed : undefined;

/** The validity state the instance projects. */
export const validityOf = <A>(shared: InstanceState<A>): ValidityState => {
  const validity = validityIn(shared.cell);
  return validity === undefined || validity._tag === "Current"
    ? current
    : { _tag: "Stale", staleAt: validity.at };
};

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

export const revisionBoxOf = <A>(shared: InstanceState<A>): Box<number> => {
  shared.revisionBox ??= Box.make(shared.realm, shared.revision);
  return shared.revisionBox;
};

/**
 * The params a refresh call aims at, in their canonical form; none for a refresh handed a function
 * whose turn has not come, since its params are computed from what landed by then.
 */
export const callParams = <A>(shared: InstanceState<A>, call: Call): Canonical | undefined => {
  const resolved = shared.resolved?.get(call.id);
  if (resolved !== undefined) {
    return resolved;
  }
  return shared.deriving?.has(call.id) === true
    ? undefined
    : { text: call.text, value: call.input };
};

/**
 * The params the newest refresh in flight aims at, skipping one handed a function whose turn has
 * not come, or the instance's own when none is in flight.
 */
export const aimedOf = <A>(shared: InstanceState<A>): Canonical => {
  const { phase } = shared.cell;
  const newest = newestRefresh(phase);
  if (newest === undefined) {
    return shared.params;
  }
  const inFlight = [
    ...(phase._tag === "Running" && phase.call.name === refreshName && !phase.call.superseded
      ? [phase.call]
      : []),
    ...("inbox" in phase ? phase.inbox.filter((call) => call.name === refreshName) : []),
  ];
  for (let index = inFlight.length - 1; index >= 0; index -= 1) {
    const params = callParams(shared, inFlight[index] as Call);
    if (params !== undefined) {
      return params;
    }
  }
  return shared.params;
};

export const aimedBoxOf = <A>(shared: InstanceState<A>): Box<Canonical> => {
  shared.aimedBox ??= Box.make(shared.realm, aimedOf(shared), { equals: sameParams });
  return shared.aimedBox;
};

export const aimedParamsOf = <A>(shared: InstanceState<A>): Computed<unknown> => {
  if (shared.aimedState === undefined) {
    const box = aimedBoxOf(shared);
    shared.aimedState = Computed.make(shared.realm, (read) => read(box).value);
  }
  return shared.aimedState;
};

// Forgets the function and the computed params of each refresh that has left the lane.
const forgetDerived = <A>(shared: InstanceState<A>): void => {
  if (shared.deriving === undefined || shared.deriving.size === 0) {
    return;
  }
  const { phase } = shared.cell;
  const held = new Set<number>();
  if (phase._tag === "Running") {
    held.add(phase.call.id);
  }
  if ("inbox" in phase) {
    for (const call of phase.inbox) {
      held.add(call.id);
    }
  }
  for (const id of shared.deriving.keys()) {
    if (!held.has(id)) {
      shared.deriving.delete(id);
      shared.resolved?.delete(id);
    }
  }
};

// The realm's update records can carry the change signal without exposing a writable value.
class ValidityProjection {
  readonly #changed: Atom;
  #value: ValidityState;
  readonly state: Computed<ValidityState>;
  #refreshView: { readonly state: Computed<ValidityState> } | undefined;

  constructor(realm: Realm, value: ValidityState) {
    this.#value = Object.freeze(value);
    this.#changed = Atom.make(realm);
    this.state = Computed.make(realm, (read) => {
      read(this.#changed);
      return this.#value;
    });
  }

  get refreshView(): { readonly state: Computed<ValidityState> } {
    this.#refreshView ??= Object.freeze({ state: this.state });
    return this.#refreshView;
  }

  commit(write: Write, value: ValidityState): void {
    if (!sameValidity(this.#value, value)) {
      this.#value = Object.freeze(value);
      write.changed(this.#changed);
    }
  }
}

const validityProjectionOf = <A>(shared: InstanceState<A>): ValidityProjection => {
  shared.validityProjection ??= new ValidityProjection(shared.realm, validityOf(shared));
  return shared.validityProjection;
};

export const validityStateOf = <A>(shared: InstanceState<A>): Computed<ValidityState> =>
  validityProjectionOf(shared).state;

export const refreshValidityOf = <A>(shared: InstanceState<A>) =>
  validityProjectionOf(shared).refreshView;

/** Writes each box made so far from the fields the job left; see the accessors above. */
export const commitBoxes = <A>(shared: InstanceState<A>, write: Write): void => {
  forgetDerived(shared);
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
  if (shared.revisionBox !== undefined) {
    write(shared.revisionBox, shared.revision);
  }
  if (shared.aimedBox !== undefined) {
    write(shared.aimedBox, aimedOf(shared));
  }
  if (shared.validityProjection !== undefined) {
    shared.validityProjection.commit(write, validityOf(shared));
  }
};

/** Makes an instance's shared state in the context `context`, its cell `Empty`. */
// The channels of an instance made with none of its own, outside a runtime, which never stops.
const neverStopped = (): boolean => false;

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
    channels: options.channels ?? makeChannels(context, neverStopped),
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
    revisionBox: undefined,
    aimedBox: undefined,
    aimedState: undefined,
    clock: Context.get(context, Clock.Clock),
    rule: options.resultValidity ?? staticValidity,
    validityProjection: undefined,
    postedRefresh: undefined,
    watching: false,
    cell: emptyCell,
    current: undefined,
    calls: undefined,
    params: first,
    lastRefresh: settled,
    landed: undefined,
    revision: 0,
    nextId: 0,
    unheard: undefined,
    waiting: undefined,
    calling: undefined,
    deriving: undefined,
    resolved: undefined,
    dependents: undefined,
  };
};

/**
 * Brings the instance to rest as its cell comes back to `Empty`, or comes to `Disposed` at `stop`:
 * it forgets what its last life left, so the next acquire takes the key's first params and lands as
 * the first one did, and a handle kept past `stop` reads those params.
 */
export const rest = <A>(shared: InstanceState<A>): void => {
  shared.params = shared.options.params ?? noValue;
};

/**
 * Takes an id no waiter or caller has taken: alone, a retry's demand, which no reader waits on.
 */
export const newId = <A>(shared: InstanceState<A>): number => {
  shared.nextId += 1;
  return shared.nextId;
};

/** Registers a new reader that is answered through `resume`, and answers its id. */
export const addWaiter = <A>(
  shared: InstanceState<A>,
  resume: (answer: Effect.Effect<Linked<NodeBase<A>>, ReadError>) => void
): number => {
  const waiter = newId(shared);
  shared.waiting ??= new Map();
  shared.waiting.set(waiter, resume);
  return waiter;
};

/**
 * Registers a new caller that is answered through `resume`, and builds the call it places: the
 * caller is the call's placer, so the call takes the caller's id. A pinned call carries its
 * incarnation.
 */
export const addCall = <A>(
  shared: InstanceState<A>,
  caller: Caller | undefined,
  kind: Call["kind"],
  name: string,
  taken: Canonical,
  admission: Admission,
  incarnation: number | undefined,
  supersedesQueued = false
): Extract<Intent, { readonly _tag: "Call" }> => {
  const id = newId(shared);
  if (caller !== undefined) {
    shared.calling ??= new Map();
    shared.calling.set(id, caller);
  }
  const call: Call = {
    id,
    name,
    kind,
    text: taken.text,
    input: taken.value,
    admission,
    callers: caller === undefined ? noWaiters : waitersOf(id),
    superseded: false,
  };
  return {
    _tag: "Call",
    call: supersedesQueued ? { ...call, supersedesQueued: true } : call,
    ...(incarnation === undefined ? {} : { incarnation }),
  };
};

/**
 * A caller leaves: its address goes, and its `Abort` reaches the kernel, which ignores a caller on
 * no call, one already answered among them.
 */
export const leaveCall = <A>(
  shared: InstanceState<A>,
  jobs: Pick<Jobs, "post">,
  caller: number
): void => {
  shared.calling?.delete(caller);
  jobs.post({ _tag: "Abort", caller });
};

// The step that takes a fork off the job's stack: a microtask, so starting work waits for no turn of
// the host. The host's turns belong to the work itself, which yields on its context's scheduler.
const offStack = Effect.provideService(
  Effect.yieldNow,
  EffectScheduler.Scheduler,
  new EffectScheduler.MixedScheduler("sync")
);

/**
 * Forks `effect` in `context`, on that context's scheduler. A fork leaves the job's stack first, so
 * its body never runs on it.
 */
export const fork = <X, Y>(
  context: Context.Context<never>,
  effect: Effect.Effect<X, Y>
): Fiber.Fiber<X, Y> => Effect.runForkWith(context)(Effect.andThen(offStack, effect));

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
 * one millisecond still move `landedAt` and wake its watchers, counts it in the revision, and
 * answers the clock's time.
 */
export const stampLanding = <A>(shared: InstanceState<A>): number => {
  const now = shared.clock.currentTimeMillisUnsafe();
  shared.landed = shared.landed === undefined ? now : Math.max(now, shared.landed + 1);
  shared.revision += 1;
  // A value that lands is current from the clock's time, not the stamp: the stamp moves on by a
  // millisecond per landing only so its watchers see each one, which must not push `staleAfter`.
  // Whether the value is current is the landing's own call: an acquire's always is, a refresh's
  // is unless a mark came after it began.
  return now;
};
