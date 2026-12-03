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
import { type Intent, type Order, step } from "../kernel/cell";
import type { Output } from "../kernel/scheduler";
import { hasValue } from "../kernel/value";
import { deliver, deliverCall } from "./answer";
import { interruptCall, startCall } from "./call";
import { startAcquire, startClose, startLive, unlinkEnded } from "./incarnation";
import { commitBoxes, type InstanceState, settled, stampLanding } from "./instanceState";
import { land } from "./landing";
import { settleCurrentMark } from "./validity";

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
  /** Owes the instance's projection write to `commits`, for a job that changed it but no cell. */
  readonly touch: (commits: Commits) => void;
  /**
   * Answers once the intent's job has run, and never waits for a close it ordered: the close runs
   * on in its own fiber, and the instance's scope waits for it.
   */
  readonly stepped: (intent: Intent) => Effect.Effect<void>;
}

/**
 * The job interpreter of the instance whose state is `shared`. Its methods are written once, on
 * the class, so an instance holds only its fields.
 */
export class InstanceJobs<A> implements Jobs {
  readonly #shared: InstanceState<A>;
  // Tells the runtime, in the job that destroys the instance, with that job's writes.
  readonly #destroyed: (commits: Commits) => void;
  // The projection this instance's boxes hold is written from its fields as the job ends. It is
  // one function per instance, so a job that steps the instance twice still writes it once.
  readonly #commit: (write: Write) => undefined;

  constructor(shared: InstanceState<A>, destroyed: (commits: Commits) => void) {
    this.#shared = shared;
    this.#destroyed = destroyed;
    this.#commit = (write) => {
      commitBoxes(shared, write);
    };
  }

  // Steps the cell and carries out its orders as bookkeeping. A cascade steps each linked
  // dependent the same way, inside the job, so the whole cascade commits in the job's one write.
  // A refresh that lands other params restarts the live body with them, once the orders are
  // carried.
  // An evict marks the instance evicted until its next acquire, whatever phase it meets. A step
  // that then leaves it `Empty`, with nothing waiting, destroys it: the runtime is told once its
  // orders are carried, in the same job, so it forgets the instance before any later job could
  // reach it by its key. A withdrawn acquire leaves it `Empty` too, and destroys nothing until an
  // evict.
  apply(intent: Intent, commits: Commits): void {
    const shared = this.#shared;
    const before = shared.params;
    // A call lands before its validity mark settles, so a stage that throws as it lands leaves
    // the mark unapplied, as a body that failed does.
    const landed = land(shared, intent);
    settleCurrentMark(shared, landed);
    const [next, orders] = step(shared.cell, landed);
    // Only an acquire's success moves a cell from `Acquiring` to a phase with a value.
    if (shared.cell.phase._tag === "Acquiring" && hasValue(next.phase)) {
      stampLanding(shared);
      // Each incarnation's value lands current, a state of its own and no transition, so no
      // event: a mark of the incarnation before it was a mark of a value that is gone.
      shared.staleAt = undefined;
    }
    if (intent._tag === "Evict") {
      shared.evicted = true;
    }
    if (next.phase._tag === "Acquiring") {
      shared.evicted = false;
    }
    shared.cell = next;
    for (const order of orders) {
      this.#carry(order, commits);
    }
    if (shared.params.text !== before.text) {
      startLive(shared);
    }
    commits.add(this.#commit);
    if (
      shared.onward !== undefined &&
      !shared.gone &&
      shared.evicted &&
      shared.cell.phase._tag === "Empty"
    ) {
      shared.gone = true;
      this.#destroyed(commits);
    }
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

  stepped(intent: Intent): Effect.Effect<void> {
    return Effect.callback<void>((resume) => {
      this.post(intent, () => resume(Effect.void));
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
        shared.lastRefresh = settled;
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
        shared.lastRefresh = settled;
        // The ended incarnation's links stop cascading; its dependencies' closes still wait for
        // its close.
        if (shared.unended !== undefined) {
          shared.unended.lifetime.ended = true;
          unlinkEnded(shared.unended.lifetime);
          shared.trace.incarnationEnded(shared.unended.lifetime.number, order.reason);
          shared.unended = undefined;
        }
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
      case "AnswerCaller":
        shared.scheduler.post("Answer", () => deliverCall(shared, order.to, order.answer));
        return;
    }
  }

  touch(commits: Commits): void {
    commits.add(this.#commit);
  }
}
