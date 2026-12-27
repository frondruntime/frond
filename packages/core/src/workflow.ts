// A workflow is host work over several nodes in steps, such as sign-out: an operation, then an
// evict. Its program is a plain Effect over the handles of the runtime it is handed, and the run
// belongs to that runtime, not to its caller, so a sign-out button that unmounts mid-run does not
// leave a signed-out session over live dependents. `runtime/workflows.ts` says how runs are gated.
// A run takes an input, such as the name a sign-in signs in with, which events and reports never
// carry: they name the workflow and the run's ordinal only.
//
// A workflow holds no write: each step lands as it would anywhere else, an evict's cascade in one
// update. `recover` is how an author puts things right when a step failed after an earlier one
// wrote, since nothing undoes that write on its own.
import type { Cause, Effect } from "effect";
import type { InputSchema } from "./operation";
import type { ReadError } from "./runtime/answer";
import type { Runtime } from "./runtime/runtime";

/**
 * What `Workflow.define` takes, typed by the program's value, its failure, a `ReadError` as every
 * call's is, and its input, `undefined` for a workflow run with none.
 */
export interface WorkflowSpec<A, F extends ReadError, I = undefined> {
  /**
   * The workflow's name, which events and reports carry, so it is a code identifier, never an
   * application value. A run joins one in flight or queued of the same definition with an equal
   * input, not the same name, so two definitions that share a name run apart.
   */
  readonly name: string;
  /**
   * The input's schema, which types the program's and `recover`'s input. A run whose input fails
   * the schema's type side, its checks included, dies before it is queued: neither the program nor
   * `recover` runs. The devtools hub decodes the JSON it is handed with it. Left out, the program's
   * own parameter types the input, and nothing checks it.
   */
  readonly input?: InputSchema<I>;
  /**
   * The steps, over the handles of the runtime the run belongs to, handed the run's input. It fails
   * only with a `ReadError`, as every call does, so a failure of its own is written as `Failed`.
   */
  readonly program: (runtime: Runtime, input: I) => Effect.Effect<A, F>;
  /**
   * Runs after the program failed or died, handed its cause and the run's input, before the next
   * run starts; never after a success, or after `stop` interrupted the run. What it answers is
   * dropped: its end reaches the events.
   */
  readonly recover: (
    cause: Cause.Cause<F>,
    runtime: Runtime,
    input: I
  ) => Effect.Effect<unknown, unknown>;
}

/** A workflow as `runtime.workflow` runs it, typed by its program's value, failure, and input. */
export interface Workflow<A, F extends ReadError, I = undefined> extends WorkflowSpec<A, F, I> {
  readonly _tag: "Workflow";
}

/**
 * Declares a workflow: `Frond.Workflow.define({ name, program, recover })`. The input is the
 * program's second parameter, and a workflow whose program takes none is run with none.
 */
export const define = <A, F extends ReadError = never, I = undefined>(
  spec: WorkflowSpec<A, F, I>
): Workflow<A, F, I> =>
  Object.freeze({
    _tag: "Workflow",
    name: spec.name,
    program: spec.program,
    recover: spec.recover,
    ...(spec.input === undefined ? {} : { input: spec.input }),
  });
