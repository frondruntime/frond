// The lane's calls as the interpreter runs them: the body a `Run` starts and the interrupt an
// `Interrupt` orders.
//
// A call's body runs in a fiber of its own, in a scope of the call's own that closes as the body
// ends, with the frozen copy of the input its call was made with; a call joins only one made with
// the same input. A body is
// interrupted on the step's `Interrupt` or by the close that ends its incarnation: the interpreter
// fills in nothing the step does not say.
import { Realm } from "@frondruntime/sorus-effect";
import { Effect, Fiber, type Scope, type Tracer } from "effect";
import { deserted } from "../kernel/admission";
import type { Call } from "../kernel/cell";
import { type ErasedContext, refreshName } from "../node";
import type { NodeBase } from "../nodeBase";
import type { RefreshContext } from "../refresh";
import { asFault, occurrenceOf, toJobExit, workEndOf } from "./answer";
import type { Incarnation } from "./incarnation";
import type { InstanceOptions } from "./instance";
import { fork, type InstanceState, reportDefect } from "./instanceState";
import type { Jobs } from "./job";
import type { Occurrence } from "./reports";
import { noteSpan } from "./spans";
import { openStage, writeStage } from "./stage";
import { callValidity } from "./validity";

/** A running call's body: the job the step stamped it with, and the fiber running it. */
export interface Running {
  readonly job: number;
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  bodyStarted: boolean;
}

/**
 * The context a body runs with on the incarnation's value `value`: that value as its `result`, the
 * instance's key and params, the incarnation's dependency views, the realm, and publish.
 */
export const bodyContext = <A, E>(
  shared: InstanceState<A>,
  options: InstanceOptions<A, E>,
  incarnation: Incarnation,
  value: unknown
): ErasedContext & { readonly result: A; readonly node: NodeBase<A> } => ({
  // The value an incarnation holds is its node instance, which holds the acquire's result.
  result: (value as NodeBase<A>).result,
  node: value as NodeBase<A>,
  key: options.key,
  dependencies: incarnation.dependencies,
  params: shared.params.value,
  realm: shared.realm,
  publish: shared.channels.publish,
});

/** The `update` a live body is handed: one Sorus `Realm.update` of `realm`. */
export const updateOf =
  (realm: Realm): RefreshContext<unknown>["update"] =>
  (recipe) => {
    Realm.update(realm, recipe);
  };

// The step that ordered `Run` left the cell `Running` that call as `job`, with the value its
// incarnation holds, so the body reads the result the lane runs it on.
// A refresh's body reads the params it aims at; any other body reads the instance's own.
/** Starts the body of `call` as `job`; see the comment above. */
export const startCall = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  job: number,
  call: Call
): void => {
  const { context, operations, trace, spans, options } = shared;
  const { phase } = shared.cell;
  const incarnation = shared.current;
  if (phase._tag !== "Running" || incarnation === undefined) {
    reportDefect(
      shared,
      new Error(`frond: Run ${call.name} reached an instance with no lane to run it on`),
      shared.cell.incarnation
    );
    return;
  }
  // Whether the body's fiber has ended: a write its own forked work makes after that lands in no
  // stage, since nothing would ever land or drop it.
  const life = { ended: false };
  const body = bodyOf(shared, jobs, job, call, incarnation.lifetime.number, life);
  if (body === undefined) {
    reportDefect(
      shared,
      new Error(`frond: Run ${call.name} reached a node that declares no body by that name`),
      incarnation.lifetime.number
    );
    return;
  }
  const ctx = bodyContext(shared, options, incarnation, phase.value);
  const number = incarnation.lifetime.number;
  // The body's span hangs off the span current where its placer made the call, while that caller
  // still waits; a call every caller left has none to hang off.
  const parent = shared.calling?.get(call.id)?.parent;
  // The span the body ran in, which its report names.
  let span: Tracer.AnySpan | undefined;
  const refreshes = call.name === refreshName;
  const started: Running = {
    job,
    bodyStarted: false,
    fiber: fork(
      context,
      spans.call(
        noteSpan(
          spans,
          (current) => {
            span = current;
          },
          Effect.suspend(() => {
            started.bodyStarted = true;
            // The call's own scope: what the body adds to it is released as the body ends, before
            // its callers are answered, so a node that lives long holds nothing of a settled call.
            return Effect.scoped(body(ctx));
          })
        ),
        number,
        job,
        call.name,
        parent
      )
    ),
  };
  shared.running = started;
  trace.callStarted(number, job, call.name);
  started.fiber.addObserver((ran) => {
    life.ended = true;
    if (shared.running === started) {
      shared.running = undefined;
    }
    // A body may end with an exit it shares with other runs, such as a module-level
    // `Effect.fail`, so the exit its callers are answered from is made anew for this occurrence,
    // and its report is filed under it.
    const exit = occurrenceOf(ran);
    const settled = toJobExit(exit);
    const occurrence: Occurrence = {
      kind: "call",
      job,
      call: call.name,
      run: null,
      incarnation: number,
      failures: refreshes ? options.refresh?.failures : operations.get(call.name)?.failures,
      span,
    };
    shared.reports.settled(settled, exit, occurrence);
    // A body that succeeded with a stage ends as its stage lands or not, so its stage keeps
    // where it ran, and the landing ends it.
    const staged = shared.callStages?.get(job);
    if (staged !== undefined && settled._tag === "Success") {
      staged.ended = occurrence;
    } else {
      trace.callEnded(number, job, call.name, workEndOf(settled));
    }
    jobs.post({ _tag: "Settled", job, exit: settled }, undefined, () => {
      const fault = settled._tag === "Failure" ? asFault(settled.failure) : undefined;
      if (fault?._tag === "Defect" && !answersCallers(shared, job)) {
        // A defect the settle answers no caller with, such as a cleanup that died under the
        // interrupt of a call its callers left or `latest` superseded, or that a close ended, is
        // logged as a live body's is, or nothing but its report would tell of it.
        reportDefect(shared, fault.defect, number);
      }
    });
  });
};

// Whether the settle of `job`, stepped now, answers callers with its exit: the job still runs
// on the lane, and its call was neither superseded nor left by every caller.
const answersCallers = <A>(shared: InstanceState<A>, job: number): boolean => {
  const { phase } = shared.cell;
  return (
    phase._tag === "Running" && phase.job === job && !phase.call.superseded && !deserted(phase.call)
  );
};

// The body `call` runs with its input as `job`, handed the context `startCall` builds; none for
// a name the node does not declare. Each body's `update` writes into a stage of the call's own,
// which its settle lands or drops. An operation's body sees its node's validity, pinned to the
// incarnation it runs on.
const bodyOf = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  job: number,
  call: Call,
  number: number,
  life: { readonly ended: boolean }
):
  | ((ctx: ErasedContext & { readonly result: A }) => Effect.Effect<unknown, unknown, Scope.Scope>)
  | undefined => {
  const update = stagedUpdate(shared, job, call.name, life);
  if (call.name === refreshName) {
    const refresh = shared.options.refresh;
    return refresh === undefined
      ? undefined
      : (ctx) => refresh.body({ ...ctx, params: call.input, update });
  }
  const operation = shared.operations.get(call.name);
  return operation === undefined
    ? undefined
    : (ctx) =>
        operation.body(
          { ...ctx, update, validity: callValidity(shared, jobs, number, job) },
          call.input
        );
};

// The `update` a body of `job` is handed: its first write opens the call's stage, named for the
// call, and every write goes into it until the body ends; a write after that does nothing.
const stagedUpdate =
  <A>(
    shared: InstanceState<A>,
    job: number,
    name: string,
    life: { readonly ended: boolean }
  ): RefreshContext<unknown>["update"] =>
  (recipe) => {
    if (life.ended) {
      return;
    }
    let staged = shared.callStages?.get(job);
    if (staged === undefined) {
      staged = { stage: openStage(shared.realm, name), call: name, ended: undefined };
      shared.callStages ??= new Map();
      shared.callStages.set(job, staged);
    }
    writeStage(staged.stage, recipe);
  };

// An unstarted body is interrupted on the job's stack, before it can enter author code. A
// started one is interrupted from a fiber of its own, so its finalizers never run on the job's
// stack; its settle releases the lane.
/** Interrupts the body `job` runs, if it is the running one; see the comment above. */
export const interruptCall = <A>(shared: InstanceState<A>, job: number): void => {
  const call = shared.running;
  if (call === undefined || call.job !== job) {
    return;
  }
  if (call.bodyStarted) {
    fork(shared.context, Fiber.interrupt(call.fiber));
  } else {
    call.fiber.interruptUnsafe();
  }
};
