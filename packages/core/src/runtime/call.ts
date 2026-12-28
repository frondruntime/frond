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
import { callJournal, stageAnswer } from "./journal";
import { opaqueDefects } from "./opaque";
import { onLane } from "./ownLane";
import { derivedParams } from "./refreshRouting";
import { noteSpan } from "./spans";
import { openStage, writeStage } from "./stage";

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
  const body = bodyOf(shared, jobs, job, call);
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
    replayed: undefined,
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
            // A stage's recipe that threw owns the answer once the scope has closed, so a stage a
            // finalizer lands counts, and an opaque body's defects are replaced after both, so
            // neither a finalizer's defect nor a recipe's throw escapes with its own text. The
            // body's own defect is replaced inside the scope too, before a span it scoped ends.
            return opaqueDefects(
              stageAnswer(
                record,
                callScoped(
                  onLane(
                    shared.self ?? shared,
                    `${call.kind} ${call.name} of ${options.name ?? "a node"}`,
                    opaqueDefects(body.run(ctx, record), body.opaque, body.where)
                  )
                )
              ),
              body.opaque,
              body.where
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
    const exit = occurrenceOf(ran);
    const settled = toJobExit(exit);
    shared.reports.settled(settled, exit, callAt(record, job));
    jobs.postSteps("Settled", (commits) => {
      jobs.settle(job, settled, number, commits);
    });
  });
};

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
  call: Call
): Body<A> | undefined => {
  if (call.kind === "refresh") {
    const refresh = shared.options.refresh;
    if (refresh === undefined) {
      return undefined;
    }
    // A refresh handed a function computes its params now, from the params that landed before
    // its turn; a function that throws, or answers no plain data, ends that refresh with its defect.
    const derive = shared.deriving?.get(call.id);
    const derived = derive === undefined ? undefined : derivedParams(derive, shared.params.value);
    if (derived?._tag === "Params") {
      shared.resolved ??= new Map();
      shared.resolved.set(call.id, derived.params);
    }
    const input = derived?._tag === "Params" ? derived.params.value : call.input;
    return {
      run: (ctx, record) =>
        derived?._tag === "Defect"
          ? Effect.die(derived.defect)
          : refresh.body(
              new RefreshBodyContext(
                shared,
                ctx,
                input,
                stagedUpdate(shared, heldOf(shared, job, record), call.name)
              )
            ),
      opaque: refresh.opaque,
      where: `${shared.options.name ?? "a node"}.refresh`,
    };
  }
  const operation = shared.operations.get(call.name);
  if (operation === undefined) {
    return undefined;
  }
  const where = `${shared.options.name ?? "a node"}.${call.name}`;
  // The revision as the call is run: what landed before its body starts.
  const revision = shared.revision;
  return {
    run: (ctx, record) =>
      Effect.provideService(
        operation.body(
          { ...ctx, revision, validity: { state: validityStateOf(shared) } },
          call.input
        ),
        Journal,
        callJournal(
          shared,
          jobs,
          job,
          record,
          call.name,
          operation.opaque === true ? where : undefined
        )
      ),
    opaque: operation.opaque,
    where,
  };
};

// A body as `startCall` runs it: the Effect, whether its defects are opaque, and the name an opaque
// defect gives.
interface Body<A> {
  readonly run: (
    ctx: BodyContext<A>,
    record: CallRecord
  ) => Effect.Effect<unknown, unknown, Scope.Scope>;
  readonly opaque: boolean | undefined;
  readonly where: string;
}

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

// The `update` a refresh body is handed: its first write opens the call's hidden stage, named for
// the call, and every write goes into it while the call is held.
const stagedUpdate =
  <A>(
    shared: InstanceState<A>,
    held: () => CallRecord | undefined,
    name: string
  ): RefreshContext<unknown>["update"] =>
  (recipe) => {
    const holding = held();
    if (holding === undefined) {
      return;
    }
    holding.stage ??= openStage(shared.realm, name, false);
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
