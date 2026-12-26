// The lane's calls as the interpreter runs them: the body a `Run` starts and the interrupt an
// `Interrupt` orders.
//
// A call's body runs in a fiber of its own, in a scope of the call's own that closes as the body
// ends, with the frozen copy of the input its call was made with; a call joins only one made with
// the same input. A body is
// interrupted on the step's `Interrupt` or by the close that ends its incarnation: the interpreter
// fills in nothing the step does not say. Each running call has a record, made as its body is
// forked and removed where the call ends, which also emits its end event, once.
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Context, Effect, Exit, Fiber, Scope, Tracer } from "effect";
import { Journal } from "../journal";
import type { Call } from "../kernel/cell";
import { lands } from "../kernel/lane";
import type { ErasedContext } from "../node";
import type { NodeBase } from "../nodeBase";
import type { RefreshContext } from "../refresh";
import { occurrenceOf, toJobExit } from "./answer";
import type { Incarnation } from "./incarnation";
import type { InstanceOptions } from "./instance";
import {
  type CallRecord,
  callAt,
  fork,
  type InstanceState,
  refreshValidityOf,
  reportDefect,
  validityStateOf,
} from "./instanceState";
import type { Jobs } from "./job";
import { callJournal } from "./journal";
import { opaqueDefects } from "./opaque";
import { onLane } from "./ownLane";
import { noteSpan } from "./spans";
import { openStage, stoppedStage, writeStage } from "./stage";

type BodyContext<A> = ErasedContext & { readonly result: A; readonly self: () => NodeBase<A> };

/**
 * The context a body runs with on the incarnation's value `value`: that value as its `result`, the
 * instance's key and params, the incarnation's dependency views, the realm, and publish.
 */
export const bodyContext = <A, E>(
  shared: InstanceState<A>,
  options: InstanceOptions<A, E>,
  incarnation: Incarnation,
  value: unknown
): BodyContext<A> => ({
  // The value an incarnation holds is its node instance, which holds the acquire's result.
  result: (value as NodeBase<A>).result,
  // `ctx.self<Room>()` only names the class for the types: it answers the instance it holds.
  self: () => value as NodeBase<A>,
  key: options.key,
  dependencies: incarnation.dependencies,
  params: shared.params.value,
  realm: shared.realm,
  publish: shared.channels.publish,
});

class RefreshBodyContext<A> implements BodyContext<A> {
  readonly #shared: InstanceState<A>;
  readonly result: A;
  readonly self: BodyContext<A>["self"];
  readonly key: unknown;
  readonly dependencies: BodyContext<A>["dependencies"];
  readonly realm: Realm;
  readonly publish: BodyContext<A>["publish"];

  constructor(
    shared: InstanceState<A>,
    context: BodyContext<A>,
    readonly params: unknown,
    readonly update: RefreshContext<A>["update"]
  ) {
    this.#shared = shared;
    this.result = context.result;
    this.self = context.self;
    this.key = context.key;
    this.dependencies = context.dependencies;
    this.realm = context.realm;
    this.publish = context.publish;
  }

  get validity(): RefreshContext<A>["validity"] {
    return refreshValidityOf(this.#shared);
  }
}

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
  const { context, trace, spans, options } = shared;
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
  const visible =
    call.kind === "operation" && shared.operations.get(call.name)?.optimistic === true;
  const body = bodyOf(shared, jobs, job, call, visible);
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
  // still waits. A call whose placer left, or that nobody placed, such as a stale value's refresh,
  // hangs off the span the runtime was made under.
  const placer = shared.calling?.get(call.id);
  const parent =
    placer === undefined
      ? Context.getOrUndefined(shared.context, Tracer.ParentSpan)
      : placer.parent;
  const record: CallRecord = {
    bodyStarted: false,
    stage: undefined,
    blocks: new Set(),
    word: undefined,
    call: call.name,
    incarnation: number,
    span: undefined,
    // The fork yields first, so the body reads the record only once it is made.
    fiber: fork(
      context,
      spans.call(
        noteSpan(
          spans,
          (current) => {
            record.span = current;
          },
          Effect.suspend(() => {
            record.bodyStarted = true;
            // The call's own scope: what the body adds to it is released as the body ends, before
            // its callers are answered, so a node that lives long holds nothing of a settled call.
            return callScoped(
              onLane(
                shared.self ?? shared,
                `${call.kind} ${call.name} of ${options.name ?? "a node"}`,
                body(ctx, record)
              )
            );
          })
        ),
        number,
        job,
        call.name,
        parent
      )
    ),
  };
  shared.calls ??= new Map();
  shared.calls.set(job, record);
  trace.callStarted(number, job, call.name);
  record.fiber.addObserver((ran) => {
    // A body may end with an exit it shares with other runs, such as a module-level
    // `Effect.fail`, so the exit its callers are answered from is made anew for this occurrence,
    // and its report is filed under it.
    let exit = occurrenceOf(ran);
    let settled = toJobExit(exit);
    const report = () => shared.reports.settled(settled, exit, callAt(record, job));
    // A failed body's preview can still stop before its settle drops it. File
    // that call's report after the job, off its stack and before any answer.
    // A successful body meets the same defect when the stage lands.
    const preview = visible && Exit.isFailure(ran) ? record.stage : undefined;
    if (preview === undefined) report();
    jobs.postSteps(
      "Settled",
      (commits) => {
        const stopped =
          preview !== undefined && lands(shared.cell, job) ? stoppedStage(preview) : undefined;
        if (stopped !== undefined && Exit.isFailure(ran)) {
          exit = replayDefect(stopped.failure, ran.cause);
          settled = toJobExit(exit);
        }
        jobs.settle(job, settled, number, commits);
      },
      preview === undefined ? undefined : report
    );
  });
};

// The replay owns the answer. Keep independent defects, such as a finalizer's,
// beside it, even if the body failed after the preview stopped.
const replayDefect = (defect: unknown, cause: Cause.Cause<unknown>) =>
  Exit.failCause(
    Cause.fromReasons([
      Cause.makeDieReason(defect),
      ...cause.reasons.filter(
        (reason) => Cause.isDieReason(reason) && !Object.is(reason.defect, defect)
      ),
    ])
  );

/**
 * `effect` in a scope of its own, closed as it ends. Its exit is the body's, with what its
 * finalizers ended in added beside, never merged: Effect's own `scoped` turns a body's failure into
 * a defect when a finalizer dies, and the body's callers are answered with what the body itself
 * ended in, while the finalizer's defect, which no answer holds, is logged at the settle.
 */
const callScoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>): Effect.Effect<A, E> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Scope.make(), (scope) =>
      Effect.flatMap(Effect.exit(restore(Scope.provide(effect, scope))), (ended) =>
        Effect.flatMap(Effect.exit(Scope.close(scope, ended)), (closed) =>
          Exit.isSuccess(closed)
            ? ended
            : Effect.failCause(
                Exit.isSuccess(ended) ? closed.cause : Cause.combine(ended.cause, closed.cause)
              )
        )
      )
    )
  );

// The body `call` runs with its input as `job`, handed the context `startCall` builds and the
// call's record; none for a name the node does not declare. Each body's `update` writes into a
// stage of the call's own, which its settle lands or drops. Both bodies read the node's validity.
// An operation's validity words are held with the call the same way as its writes.
const bodyOf = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  job: number,
  call: Call,
  visible: boolean
):
  | ((ctx: BodyContext<A>, record: CallRecord) => Effect.Effect<unknown, unknown, Scope.Scope>)
  | undefined => {
  if (call.kind === "refresh") {
    const refresh = shared.options.refresh;
    return refresh === undefined
      ? undefined
      : (ctx, record) =>
          opaqueDefects(
            refresh.body(
              new RefreshBodyContext(
                shared,
                ctx,
                call.input,
                stagedUpdate(shared, heldOf(shared, job, record), call.name, visible)
              )
            ),
            refresh.opaque,
            `${shared.options.name ?? "a node"}.refresh`
          );
  }
  const operation = shared.operations.get(call.name);
  if (operation === undefined) {
    return undefined;
  }
  return (ctx, record) =>
    opaqueDefects(
      Effect.provideService(
        operation.body({ ...ctx, validity: { state: validityStateOf(shared) } }, call.input),
        Journal,
        callJournal(shared, jobs, job, record, call.name)
      ),
      operation.opaque,
      `${shared.options.name ?? "a node"}.${call.name}`
    );
};

// The record of the call on `job` while its writes and validity words still count: until its
// body's fiber ends, and while the call has not ended, as its close gives up on it at the limit.
// None after that, so a write or a word then does nothing, and a write the body's own forked work
// makes after the body ended lands in no stage, since nothing would ever land or drop it.
const heldOf =
  <A>(shared: InstanceState<A>, job: number, record: CallRecord) =>
  (): CallRecord | undefined =>
    record.fiber.pollUnsafe() === undefined && shared.calls?.get(job) === record
      ? record
      : undefined;

// The `update` a body is handed: its first write opens the call's stage, named for the call and
// visible when its operation is optimistic, and every write goes into it while the call is held.
const stagedUpdate =
  <A>(
    shared: InstanceState<A>,
    held: () => CallRecord | undefined,
    name: string,
    visible: boolean
  ): RefreshContext<unknown>["update"] =>
  (recipe) => {
    const holding = held();
    if (holding === undefined) {
      return;
    }
    holding.stage ??= openStage(shared.realm, name, visible);
    writeStage(holding.stage, recipe);
  };

// An unstarted body is interrupted on the job's stack, before it can enter author code. A
// started one is interrupted from a fiber of its own, so its finalizers never run on the job's
// stack; its settle releases the lane.
/** Interrupts the body `job` runs, if its call is running; see the comment above. */
export const interruptCall = <A>(shared: InstanceState<A>, job: number): void => {
  const call = shared.calls?.get(job);
  if (call === undefined) {
    return;
  }
  if (call.bodyStarted) {
    fork(shared.context, Fiber.interrupt(call.fiber));
  } else {
    call.fiber.interruptUnsafe();
  }
};
