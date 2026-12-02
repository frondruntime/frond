// One scheduler per runtime. A job only updates state and returns its outputs. The one caller code
// a job runs on its own stack is the Sorus watchers of its state write, its last act, once its
// bookkeeping is done. Other caller code (a reader's resume, a reporter) is an output: it runs once
// its job has returned and its label is cleared, so it never meets a job's bookkeeping half done.
//
// Each `post` schedules one task on the caller's Effect dispatcher, from the poster's own stack: the
// task runs the job, then its outputs, then its `done`. There is no queue of our own and no pump:
// the dispatcher's first-in, first-out order is the only order, so a job that posts the next job,
// or a reader that reads again without yielding, lands behind whatever already waits, such as
// another instance's close. A test clock tracks the tasks scheduled while its wake runs, so every
// job a wake posts, and every job those post, is tracked.
//
// A job or an output that throws reaches `fail` as a task of its own: a dispatcher runs its batch
// of tasks with no catch, so one escaping throw would drop every other task in it. The default
// `fail` throws from a microtask of its own.
//
// There is no runtime-wide wait: each wait names its own target. A job's `done` runs after that
// job's outputs, even when it threw, so a caller can answer once its intent has been stepped.
//
// The scheduler has no lifetime of its own: a job posted at any time runs. Whatever owns the
// instances also owns their shutdown, so cleanup posted while that shutdown runs is never dropped.
import { Effect, Scheduler as EffectScheduler } from "effect";

/** Caller code a job hands back. It runs once the job has returned, never on a job's stack. */
export type Output = () => void;

/** Updates state, and returns the caller code to run once it has returned. */
export type Job = () => ReadonlyArray<Output>;

/**
 * Where a reported defect was found, as names and ids the reporter attaches to it; empty for a
 * defect a job or an output threw, which the scheduler finds without knowing whose job it was.
 */
export type ReportedAt = Readonly<Record<string, string | number>>;

export interface Scheduler {
  /**
   * Schedules a job as a dispatcher task of its own. It runs after every task already scheduled,
   * never inside the poster. Its outputs run right after it, then `done`, which still runs when
   * the job throws.
   */
  readonly post: (label: string, job: Job, done?: Output) => void;
  /** The label of the job on the stack, if any: a job's outputs and `done` run with none. */
  readonly running: () => string | undefined;
  /**
   * Hands a defect, and where it was found, to `fail` in a task of its own, never on the stack
   * that found it.
   */
  readonly report: (error: unknown, at?: ReportedAt) => void;
}

const nowhere: ReportedAt = Object.freeze({});

const throwLater = (error: unknown): void =>
  queueMicrotask(() => {
    throw error;
  });

/**
 * Makes the scheduler on the caller's Effect scheduler, captured once: a scheduler made outside a
 * test clock's layer schedules outside its tracking, so it is made in the context the runtime runs
 * in. A defect in a job or an output reaches `fail`, which defaults to throwing from a microtask
 * of its own.
 */
export const makeScheduler = (
  fail: (error: unknown, at: ReportedAt) => void = throwLater
): Effect.Effect<Scheduler> =>
  Effect.gen(function* () {
    const dispatcher = (yield* EffectScheduler.Scheduler).makeDispatcher();
    let running: string | undefined;

    const report = (error: unknown, at: ReportedAt = nowhere): void =>
      dispatcher.scheduleTask(() => fail(error, at), 0);

    const attempt = (output: Output): void => {
      try {
        output();
      } catch (error) {
        report(error);
      }
    };

    // The job and its outputs sit in one `try`, and `done` runs from its `finally`. A job that
    // throws hands back no outputs, and its defect is reported once.
    const runTask = (label: string, job: Job, done: Output | undefined): void => {
      try {
        running = label;
        let outputs: ReadonlyArray<Output>;
        try {
          outputs = job();
        } finally {
          running = undefined;
        }
        for (const output of outputs) {
          attempt(output);
        }
      } catch (error) {
        report(error);
      } finally {
        if (done !== undefined) {
          attempt(done);
        }
      }
    };

    return {
      post: (label, job, done) => dispatcher.scheduleTask(() => runTask(label, job, done), 0),
      running: () => running,
      report,
    };
  });
