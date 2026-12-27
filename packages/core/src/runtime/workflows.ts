// One runtime's workflow runs: one at a time, each in a fiber of the runtime's own.
//
// A run is forked in the runtime's captured context, so its caller only waits on it: a caller that
// leaves ends its own wait and the run goes on, the opposite of an operation's body, which its last
// caller's leaving interrupts. The reason is a sign-out started by a component that the sign-out
// unmounts. A run of a definition already in flight or queued with an equal input joins that run,
// so two sign-outs started together run once; any other run, of another definition, of one that
// shares its name, or of the same one with another input, queues behind the newest run, each one
// awaiting the one before it, so runs start in the order they were asked for and the chain is the
// only queue. Joining is by definition, not name, since a caller is typed by its own definition's
// program and must never be answered another program's value. Inputs compare as an operation's
// join compares them: plain data by its text, anything else by identity.
//
// The program's exit is every caller's answer. After a failure or a defect, and before the next
// run starts, the run hands the cause to `recover`, whose own end only reaches the events. `stop`
// interrupts every run, queued ones included, and waits for them before the runtime's scope closes;
// a run it interrupted recovers nothing, since `stop` ends every node anyway, and its callers answer
// `Stopped`.
//
// A run started from inside a run of the same runtime would queue behind the run that waits on it,
// for good. The run's fiber carries a marker that a nested start reads, and it dies naming the
// mistake instead.
import { Cause, Context, Effect, Exit, Fiber, Schema, Tracer } from "effect";
import type { RecoverEnd, WorkEnd } from "../event";
import { fileAlso } from "../report";
import type { Workflow } from "../workflow";
import { defectOf, occurrenceOf, type ReadError, toJobExit, workEndOf } from "./answer";
import type { WorkflowTrace } from "./events";
import type { WorkflowReports } from "./reports";
import type { Runtime } from "./runtime";
import { noWorkflowSpans, type WorkflowSpans } from "./spans";
import { takingInput } from "./takingPlain";

/** The run a fiber belongs to: the gate of its runtime and the workflow's name. */
interface Inside {
  readonly gate: object;
  readonly name: string;
}

const InsideRun = Context.Reference<Inside | undefined>("frond/workflow-run", {
  defaultValue: () => undefined,
});

type AnyWorkflow = Workflow<unknown, ReadError, unknown>;

/** A run's fiber: it answers the program's exit, and is interrupted only by `stop`. */
type RunFiber = Fiber.Fiber<Exit.Exit<unknown, ReadError>>;

export interface Workflows {
  /**
   * Runs `workflow` with `input`, or joins its run in flight or queued with an equal input, and
   * answers the program's exit.
   */
  readonly run: (
    workflow: AnyWorkflow,
    runtime: Runtime,
    input: unknown
  ) => Effect.Effect<unknown, ReadError>;
  /** Interrupts every run, queued ones included, and waits until each has ended. */
  readonly stop: Effect.Effect<void>;
}

export interface WorkflowsOptions {
  /** The runtime's captured context, which every run is forked in. */
  readonly context: Context.Context<never>;
  /** Whether the runtime's `stop` began. */
  readonly stopping: () => boolean;
  readonly trace: WorkflowTrace;
  /** What wraps each program and recover in its span. */
  readonly spans: WorkflowSpans;
  /** How a program or a recover that failed or died files its report. */
  readonly reports: WorkflowReports;
}

const stoppedRun: Effect.Effect<never, ReadError> = Effect.fail({
  _tag: "Interrupted",
  reason: "Stopped",
});

// A run ends as a node's work does, so a program or a recover that died ends as `Defect`.
const workEndOfExit = (exit: Exit.Exit<unknown, unknown>): WorkEnd => workEndOf(toJobExit(exit));

/** Makes one runtime's workflow runs; see the module comment. */
export const makeWorkflows = ({
  context,
  stopping,
  trace,
  spans,
  reports,
}: WorkflowsOptions): Workflows => {
  // Runs `effect`, noting the span current where it starts: the program's or the recover's own,
  // when the runtime opens spans.
  const noting = <A, E>(
    note: (span: Tracer.AnySpan | undefined) => void,
    effect: () => Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    Effect.withFiber((fiber) => {
      note(
        spans === noWorkflowSpans
          ? undefined
          : Context.getOrUndefined(fiber.context, Tracer.ParentSpan)
      );
      return Effect.suspend(effect);
    });
  const gate = {};
  // The runs not yet ended, by definition and then by input text, and the newest run, which the
  // next run that joins none awaits.
  const runs = new Map<AnyWorkflow, Map<string, RunFiber>>();
  // The same runs in the order they started, which `stop` interrupts newest first.
  const pending = new Set<RunFiber>();
  let newest: RunFiber | undefined;
  let started = 0;

  const body = (
    workflow: AnyWorkflow,
    runtime: Runtime,
    input: unknown,
    previous: RunFiber | undefined
  ): Effect.Effect<Exit.Exit<unknown, ReadError>> =>
    Effect.gen(function* () {
      if (previous !== undefined) {
        yield* Fiber.await(previous);
      }
      started += 1;
      const ordinal = started;
      trace.started(workflow.name, ordinal);
      // Each end as it is known: one the run does not reach is the interruption that ended it.
      let ended: WorkEnd = "Interrupted";
      let recovered: RecoverEnd = "NotRun";
      return yield* Effect.onExit(
        Effect.gen(function* () {
          let span: Tracer.AnySpan | undefined;
          const note = (current: Tracer.AnySpan | undefined) => {
            span = current;
          };
          // Made anew for this run, so its report is filed under an exit no other run shares.
          const exit = occurrenceOf(
            yield* Effect.exit(
              spans.program(
                noting(note, () => workflow.program(runtime, input)),
                workflow.name,
                ordinal
              )
            )
          );
          ended = workEndOfExit(exit);
          reports.ended(exit, "workflow", workflow.name, ordinal, span);
          if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
            recovered = "Interrupted";
            const recover = yield* Effect.exit(
              spans.recover(
                noting(note, () => workflow.recover(exit.cause, runtime, input)),
                workflow.name,
                ordinal
              )
            );
            recovered = workEndOfExit(recover);
            reports.ended(recover, "recover", workflow.name, ordinal, span, exit);
          }
          return exit;
        }),
        () =>
          Effect.sync(() => {
            trace.ended(workflow.name, ordinal, ended, recovered);
          })
      );
    });

  const start = (
    workflow: AnyWorkflow,
    runtime: Runtime,
    input: unknown,
    text: string
  ): RunFiber => {
    const { name } = workflow;
    const fiber: RunFiber = Effect.runForkWith(context)(
      Effect.andThen(
        Effect.yieldNow,
        Effect.provideService(body(workflow, runtime, input, newest), InsideRun, { gate, name })
      )
    );
    const byInput = runs.get(workflow) ?? new Map<string, RunFiber>();
    byInput.set(text, fiber);
    runs.set(workflow, byInput);
    pending.add(fiber);
    newest = fiber;
    // Registered with its cleanup at once: an observer added to a fiber that already ended runs
    // there and then, so however the run ends, even interrupted before it began, it leaves no entry.
    fiber.addObserver(() => {
      pending.delete(fiber);
      const current = runs.get(workflow);
      if (current?.get(text) === fiber) {
        current.delete(text);
        if (current.size === 0) {
          runs.delete(workflow);
        }
      }
      // A run that ended is awaited by nothing new, so its exit, the program's value, is not
      // kept alive by the runtime.
      if (newest === fiber) {
        newest = undefined;
      }
    });
    return fiber;
  };

  // The program's exit as its callers read it: a failure as it is, and a defect as `Defect`. `stop`
  // interrupts the run's fiber, not the program alone, so an interruption alone here is a program
  // that interrupted itself, answered as a defect holding the cause, as a body that does is.
  const answerOf = (exit: Exit.Exit<unknown, ReadError>): Effect.Effect<unknown, ReadError> => {
    if (Exit.isSuccess(exit)) {
      return Effect.succeed(exit.value);
    }
    const error = Cause.findErrorOption(exit.cause);
    if (error._tag === "Some") {
      // The program may fail with an error it shares with other runs, so each caller is answered
      // with its own copy, filed under this run's report.
      if (error.value._tag === "Interrupted") {
        return Effect.fail(error.value);
      }
      const answered: ReadError =
        error.value._tag === "Defect" ? defectOf(error.value.defect) : { ...error.value };
      fileAlso(answered, exit);
      return Effect.fail(answered);
    }
    // Each caller's fault is its own, filed under the report of the program's death, or of its
    // interruption of itself, which holds the cause.
    const fault: ReadError = defectOf(
      Cause.hasInterruptsOnly(exit.cause) ? exit.cause : Cause.squash(exit.cause)
    );
    fileAlso(fault, exit);
    return Effect.fail(fault);
  };

  // The input is taken when the workflow is called, as an operation's is: plain data as a frozen
  // copy, so a later write to the caller's object changes nothing of the run, and the text alone
  // decides a join.
  const run = (
    workflow: AnyWorkflow,
    runtime: Runtime,
    input: unknown
  ): Effect.Effect<unknown, ReadError> =>
    takingInput(input, (taken) =>
      Effect.gen(function* () {
        const inside = yield* InsideRun;
        if (inside !== undefined && inside.gate === gate) {
          return yield* Effect.die(
            new Error(
              `frond: workflow ${workflow.name} was started inside workflow ${inside.name}, ` +
                "which it would wait on for good; start it from the host once that run ends"
            )
          );
        }
        // Checked before the run is joined or queued, so a refused input runs no program and no
        // recover, and takes no turn of the gate.
        if (workflow.input !== undefined && !Schema.is(workflow.input)(taken?.value)) {
          return yield* Effect.die(
            new Error(`frond: workflow ${workflow.name} was run with an input its schema refuses`)
          );
        }
        if (stopping()) {
          return yield* stoppedRun;
        }
        const text = taken?.text ?? "";
        const fiber = runs.get(workflow)?.get(text) ?? start(workflow, runtime, taken?.value, text);
        // Only `stop` interrupts a run.
        const exit = yield* Fiber.await(fiber);
        return yield* Exit.isSuccess(exit) ? answerOf(exit.value) : stoppedRun;
      })
    );

  // Newest first: a queued run awaits the run before it, so each one is interrupted before the run
  // it awaits ends and could let it start.
  const stop: Effect.Effect<void> = Effect.suspend(() =>
    Fiber.interruptAll(Array.from(pending).reverse())
  );

  return { run, stop };
};
