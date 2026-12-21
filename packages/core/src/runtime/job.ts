// The job interpreter. Every intent becomes one scheduler job that steps the cell, carries out its
// orders as bookkeeping, and writes the projection, all inside one Sorus `Realm.update`, whose
// watchers run once it returns, so a watcher that throws stops nothing the step ordered. Beside
// a call stage's replay, which `land` catches, a job runs no caller code but those
// watchers: a reader resumes as an output of an answer delivered as a later job, once that job has
// returned, so it resumes only after every watcher has seen the state the step left.
//
// The interpreter fills in nothing the step does not say. The orders that start or end a fiber are
// handed to the parts that own those fibers, the incarnation lifecycle and the lane's calls, each
// of which forks and yields first, so no author code runs inside a job.
import { Realm, type Write } from "@frondruntime/sorus-effect";
import { Effect } from "effect";
import { type Intent, type Exit as JobExit, type Order, step } from "../kernel/cell";
import type { Output } from "../kernel/scheduler";
import { hasValue } from "../kernel/value";
import { idsOf } from "../kernel/waiters";
import { answeredIn, deliver, deliverCalls, logUnlessHeard, unheard } from "./answer";
import { interruptCall, startCall } from "./call";
import { endCurrent, startAcquire, startClose, startLive } from "./incarnation";
import {
  commitBoxes,
  type InstanceState,
  reportDefect,
  rest,
  settled,
  stampLanding,
} from "./instanceState";
import { land, release } from "./landing";
import { owedRefresh } from "./validity";

/** The projection writes one job owes, each written in the job's one Sorus `Realm.update`. */
export type Commits = Set<(write: Write) => undefined>;

/** How an instance's parts reach its cell: each intent is posted as one job that steps it. */
export interface Jobs {
  /**
   * Posts `intent` as a job. `done` runs after the job, as an output, so a caller can answer once
   * its intent has been stepped; `before` runs first in the job.
   */
  readonly post: (intent: Intent, done?: Output, before?: () => void) => void;
  /**
   * Posts the intent `build` answers in its job, from the cell the job meets; one answering none
   * steps nothing and writes nothing.
   */
  readonly postBuilt: (
    label: string,
    build: (commits: Commits) => Intent | undefined,
    done?: Output
  ) => void;
  /**
   * Posts a job that runs `steps` with the job's projection writes, so each instance it steps
   * through `apply`, this one or another of the runtime's, commits in the job's one Sorus `Realm.update`;
   * one that steps nothing writes nothing.
   */
  readonly postSteps: (label: string, steps: (commits: Commits) => void, done?: Output) => void;
  /** Steps the cell inside a job already running, owing its projection write to `commits`. */
  readonly apply: (intent: Intent, commits: Commits) => void;
  /**
   * Steps the settle of `job`, work of incarnation `incarnation` that ended with `exit`, inside a
   * job already running, and logs each defect of the exit the step answers nobody with.
   */
  readonly settle: (job: number, exit: JobExit, incarnation: number, commits: Commits) => void;
  /** Owes the instance's projection write to `commits`, for a job that changed it but no cell. */
  readonly touch: (commits: Commits) => void;
  /**
   * Answers once the intent's job has run, and never waits for a close it ordered: the close runs
   * on in its own fiber, and the instance's scope waits for it. `before` runs first in the job.
   */
  readonly stepped: (intent: Intent, before?: () => void) => Effect.Effect<void>;
}

/**
 * The job interpreter of the instance whose state is `shared`. Its methods are written once, on
 * the class, so an instance holds only its fields.
 */
export class InstanceJobs<A> implements Jobs {
  readonly #shared: InstanceState<A>;
  // The projection this instance's boxes hold is written from its fields as the job ends. It is
  // one function per instance, so a job that steps the instance twice still writes it once.
  readonly #commit: (write: Write) => undefined;
  constructor(shared: InstanceState<A>) {
    this.#shared = shared;
    this.#commit = (write) => {
      commitBoxes(shared, write);
      // A job that leaves a watched value stale, not held, with no refresh in flight starts its
      // refresh, whatever the job did: this runs once per job, after all its steps, and the
      // refresh's job is posted after the answers its orders posted.
      if (shared.watching) {
        owedRefresh(shared, this)?.();
      }
    };
  }

  // Steps the cell and carries out its orders as bookkeeping. A cascade steps each linked
  // dependent the same way, inside the job, so the whole cascade commits in the job's one write.
  // A refresh that lands other params restarts the live body with them, once the orders are
  // carried.
  // A step that leaves the cell `Empty` brings the instance to rest: it forgets everything one life
  // left, so the key's next acquire starts as its first did, and the runtime is told the instance
  // is no longer resident, as it is told again when the cell leaves `Empty`. A step that leaves it
  // `Disposed`, at `stop`, forgets the same, so a handle kept past `stop` reads the key's first
  // params. This is the one place the cell is assigned, so no other part has to tell a rest or a
  // stop from a life.
  apply(intent: Intent, commits: Commits): void {
    this.#step(intent, commits);
  }

  // Whatever ended the work, its settle is read once, here, against the answers its step ordered:
  // a defect the step answers someone with is theirs, and every other is logged, so a defect is
  // lost neither when nobody waits, as for a refresh no caller placed, nor when its settle is
  // stale. A reader or caller may leave before its answer is delivered: callers' delivery logs a
  // body's defect it reaches none of, and an acquire's defect, answered to each reader and queued
  // caller in a job of its own, is logged by a job posted behind those answers when none heard it.
  // A caller that left before the settle has left its call, though its own `Abort` is queued behind
  // it: the step hears every such leave first, so the settle neither answers a running call for
  // nobody nor starts a queued call none of whose callers still waits.
  settle(job: number, exit: JobExit, incarnation: number, commits: Commits): void {
    const shared = this.#shared;
    for (const caller of leftCallers(shared, job)) {
      this.#step({ _tag: "Abort", caller }, commits);
    }
    const [landed, orders] = this.#step({ _tag: "Settled", job, exit }, commits);
    if (landed._tag !== "Settled") {
      return;
    }
    for (const defect of unheard(landed.exit, answeredIn(landed.exit, orders))) {
      reportDefect(shared, defect, incarnation);
    }
    logUnlessHeard(shared, landed.exit, orders, incarnation);
  }

  // Steps `intent` as `apply` does, answering the intent the step read and the orders it gave.
  #step(intent: Intent, commits: Commits): readonly [Intent, ReadonlyArray<Order>] {
    const shared = this.#shared;
    const before = shared.params;
    // A settled call lands or drops everything it holds before the step reads its settle: its
    // stage, a refresh's params, and its body's validity word, which a stage that throws as it
    // lands drops, as a body that failed does.
    const landed = land(shared, intent);
    const [next, orders] = step(shared.cell, landed, shared.options.mint);
    // Only an acquire's success moves a cell from `Acquiring` to a phase with a value.
    if (shared.cell.phase._tag === "Acquiring" && hasValue(next.phase)) {
      // Each incarnation's value lands current, a state of its own and no transition, so no
      // event: a mark of the incarnation before it was a mark of a value that is gone.
      shared.validity = { _tag: "Current", from: stampLanding(shared) };
    }
    const resting = shared.cell.phase._tag === "Empty";
    // An evict ends a failed incarnation whether or not its close still runs: a dependent a
    // retry's cascade returns from failure starts again from its first params, as at rest, though
    // a read issued with the retry waits through that close.
    const evictedFailed =
      shared.cell.phase._tag === "Failed" &&
      landed._tag === "Evict" &&
      next.phase._tag === "Closing";
    shared.cell = next;
    if (next.phase._tag === "Empty" || next.phase._tag === "Disposed" || evictedFailed) {
      rest(shared);
    }
    if (resting !== (next.phase._tag === "Empty")) {
      shared.options.resident?.(resting);
    }
    for (const order of orders) {
      this.#carry(order, commits);
    }
    if (shared.params.text !== before.text) {
      startLive(shared);
    }
    commits.add(this.#commit);
    return [landed, orders];
  }

  // The watchers run as the job's update returns: the orders are already carried out when a
  // watcher's error reaches the writer, so a close the step ordered is never lost to it.
  post(intent: Intent, done?: Output, before?: () => void): void {
    this.postBuilt(
      intent._tag,
      () => {
        before?.();
        return intent;
      },
      done
    );
  }

  // The job steps inside its one Sorus update, so a call stage that `land` lands as the step
  // reads its settle shows together with the state it lands with: a refresh's params, an
  // operation's validity mark. A stage whose recipe throws as it replays undoes only its own
  // writes, and `land` answers the throw as the call's defect, so the job's own writes still
  // land. Carrying an order runs no author code: each carrier forks and yields first. An update
  // that writes nothing notifies nobody. A job that runs once `stop` has answered steps without
  // entering the realm: a request still in flight then is answered, and the realm the host may
  // already have disposed is never touched.
  postSteps(label: string, steps: (commits: Commits) => void, done?: Output): void {
    const { realm, scheduler, options } = this.#shared;
    scheduler.post(
      label,
      () => {
        if (options.stopped?.() === true) {
          steps(new Set());
          return [];
        }
        Realm.update(realm, (_read, write) => {
          const commits: Commits = new Set();
          steps(commits);
          for (const owed of commits) {
            owed(write);
          }
          return undefined;
        });
        return [];
      },
      done
    );
  }

  postBuilt(label: string, build: (commits: Commits) => Intent | undefined, done?: Output): void {
    this.postSteps(
      label,
      (commits) => {
        const intent = build(commits);
        if (intent !== undefined) {
          this.apply(intent, commits);
        }
      },
      done
    );
  }

  stepped(intent: Intent, before?: () => void): Effect.Effect<void> {
    return Effect.callback<void>((resume) => {
      this.post(intent, () => resume(Effect.void), before);
    });
  }

  // Carrying an order is bookkeeping and never throws: an order this instance cannot carry out
  // is reported, and the rest of the job still runs.
  #carry(order: Order, commits: Commits): void {
    const shared = this.#shared;
    switch (order._tag) {
      case "Acquire":
        startAcquire(shared, this, order.job);
        return;
      case "Close":
        startClose(shared, this, order.job);
        return;
      case "AnswerWaiter":
        shared.scheduler.post("Answer", () => deliver(shared, order.to, order.answer));
        return;
      case "Committed":
        // The projection the job writes after its orders is the reveal. The live body starts in a
        // fiber of its own, so it meets the cell `Ready`.
        startLive(shared);
        return;
      case "Ended":
        // A refresh fault belongs to the incarnation it failed on. Every close of a value comes
        // after its end; a failed acquire's close comes before its end, with no refresh to forget.
        shared.lastRefresh = settled;
        endCurrent(shared, order.reason);
        return;
      case "Cascade":
        for (const link of Array.from(shared.dependents ?? [])) {
          if (!link.lifetime.ended) {
            link.evict(commits);
          }
        }
        return;
      case "Run":
        startCall(shared, this, order.job, order.call);
        return;
      case "Interrupt":
        interruptCall(shared, order.job);
        return;
      case "AnswerCallers":
        shared.scheduler.post("Answer", () => deliverCalls(shared, order.to, order.answer));
        return;
      case "Released":
        release(shared, order.job);
        return;
    }
  }

  touch(commits: Commits): void {
    commits.add(this.#commit);
  }
}

// The callers whose resume is gone that the settle of `job` would reach: those of the operation it
// runs, and those of every queued operation the settle may start. A refresh's callers own nothing,
// so they leave it with no step. A stale settle starts nothing, so it reaches none.
const leftCallers = <A>(shared: InstanceState<A>, job: number): ReadonlyArray<number> => {
  const { phase } = shared.cell;
  if ((phase._tag !== "Running" && phase._tag !== "Acquiring") || phase.job !== job) {
    return [];
  }
  // Only leaveCall removes a live caller before the cell hears about it. Once every
  // posted Abort has run, settling needs no walk of the inbox.
  if (shared.pendingAborts === 0) {
    return [];
  }
  const calls = phase._tag === "Running" ? [phase.call, ...phase.inbox] : phase.inbox;
  return calls.flatMap((call) =>
    call.kind === "operation"
      ? idsOf(call.callers).filter((caller) => shared.calling?.has(caller) !== true)
      : []
  );
};
