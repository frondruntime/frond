// The incarnation lifecycle: how an acquire starts, links its dependencies, and closes.
//
// An incarnation reads its dependencies in its acquire's fiber, before the acquire body runs, each
// read linking the incarnation to the dependency it demanded. A dependency's `Cascade` evicts every
// linked incarnation that has not ended, in the same job, stamped with the incarnation it ends, and
// its close waits for every linked incarnation's close, so no dependency scope closes before a
// dependent's. A dependent's link stops cascading at its `Ended`.
//
// Every incarnation's scope closes on the step's `Close`, and the close reports its end as
// `Closed`. A node's live body runs in a scope of its own, which the close ends before the
// incarnation's scope, so live work never outlives what its acquire opened.
//
// A subscription an acquire makes belongs to its incarnation, and one a live body makes to its run.
// The close's job stops both receiving at once; its fiber ends their queues before anything else,
// so each consumer drains what its queue accepted and completes. A run that stops ends its own.
//
// Each acquire, live run and close emits its start when it is forked and its end when its fiber
// exits, refused settle or not, so every start has one end. A live run's end is the outcome its
// body ended with, read before the handler that reports a defect makes the fiber succeed.
import { RealmService } from "@frondruntime/sorus-effect";
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Scope,
  Tracer,
} from "effect";
import { DependencyFailed, type ErasedView, type ErasedViews } from "../dependency";
import type { WorkEnd } from "../event";
import { hasValue } from "../kernel/value";
import { noValue } from "../key";
import { construct, NodeBase } from "../nodeBase";
import { fileAlso } from "../report";
import { TimedOut } from "../timeout";
import { type Linked, type ReadError, toJobExit, workEndOf } from "./answer";
import { bodyContext, type Running, updateOf } from "./call";
import type { Owner } from "./channels";
import type { Instance } from "./instance";
import { fork, type InstanceState, paramsOf, reportDefect } from "./instanceState";
import type { Commits, Jobs } from "./job";
import { takingParams } from "./refreshRouting";
import type { Occurrence } from "./reports";
import { requestOn } from "./request";
import { noSpans, noteSpan } from "./spans";
import { takingInput } from "./takingPlain";

/**
 * One incarnation's life as its dependencies see it: its number, whether it has ended, a latch
 * done once its scope has closed, and how each dependency it linked to forgets the link.
 */
export interface Lifetime {
  readonly number: number;
  readonly closed: Deferred.Deferred<void>;
  ended: boolean;
  /**
   * Run once it has both ended and closed, so a dependency that stays, and is never read again,
   * holds nothing of a dependent that ended. A failed incarnation's scope closes before it ends,
   * and its link cascades until it ends.
   */
  readonly unlinks: Array<() => void>;
}

/** Forgets the incarnation's links once it has ended and its scope has closed. */
export const unlinkEnded = (lifetime: Lifetime): void => {
  if (lifetime.ended && Deferred.isDoneUnsafe(lifetime.closed)) {
    for (const unlink of lifetime.unlinks.splice(0)) {
      unlink();
    }
  }
};

/** Links `link` to the dependents of `shared`, unless its incarnation has already closed. */
export const linkDependent = <A>(shared: InstanceState<A>, link: Link): void => {
  if (Deferred.isDoneUnsafe(link.lifetime.closed)) {
    return;
  }
  shared.dependents ??= new Set();
  shared.dependents.add(link);
  link.lifetime.unlinks.push(() => {
    shared.dependents?.delete(link);
  });
};

/** A dependent incarnation's link to a dependency, and how a cascade evicts it. */
export interface Link {
  readonly lifetime: Lifetime;
  readonly evict: (commits: Commits) => void;
}

/**
 * One run of a live body: the scope it registers work in, the fiber running it, and the owner of
 * its subscriptions.
 */
export interface LiveRun {
  /** The run's number, as `LiveStarted` counts it. */
  readonly run: number;
  readonly scope: Scope.Closeable;
  readonly fiber: Fiber.Fiber<void>;
  readonly owner: Owner;
}

/**
 * An incarnation's resources: the scope its acquire opened, the fiber running it, its lifetime,
 * the views of its dependencies once its acquire has read them, its live body's latest run and how
 * many runs it started, and the owner of its acquire's subscriptions.
 */
export interface Incarnation {
  readonly scope: Scope.Closeable;
  readonly owner: Owner;
  /** The fiber running its acquire, let go once it ends, so an incarnation keeps no fiber done. */
  fiber: Fiber.Fiber<unknown, unknown> | undefined;
  readonly lifetime: Lifetime;
  bodyStarted: boolean;
  dependencies: ErasedViews;
  live: LiveRun | undefined;
  liveRuns: number;
}

const noDependencies: ErasedViews = Object.freeze({});

/** Forgets each dependent link whose incarnation has ended and closed. */
export const pruneDependents = <A>(shared: InstanceState<A>): void => {
  for (const link of shared.dependents ?? []) {
    if (link.lifetime.ended && Deferred.isDoneUnsafe(link.lifetime.closed)) {
      shared.dependents?.delete(link);
    }
  }
};

// A defect no call answers: logged through the scheduler's reporter, and filed as a report.
const died = <A>(shared: InstanceState<A>, defect: unknown, at: Occurrence): void => {
  reportDefect(shared, defect, at.incarnation);
  shared.reports.died(defect, at);
};

// Where a live run's defect or its finalizer's happened.
const liveAt = (
  incarnation: number,
  run: number,
  span: Tracer.AnySpan | undefined
): Occurrence => ({
  kind: "live",
  job: null,
  call: null,
  run,
  incarnation,
  span,
});

// A close fiber that dies outside the finalizers `closeScope` catches, such as of a stack overflow,
// never posts `Closed`, so its defect is reported here rather than lost.
const trackClose = <A>(
  shared: InstanceState<A>,
  effect: Effect.Effect<void>,
  at: Occurrence
): void => {
  const fiber = fork(shared.context, effect);
  shared.closes ??= new Set();
  shared.closes.add(fiber);
  fiber.addObserver((exit) => {
    shared.closes?.delete(fiber);
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      died(shared, Cause.squash(exit.cause), at);
    }
  });
};

// Closes `scope`, answering `Defect` when a finalizer died and `Success` otherwise. A finalizer
// that dies is reported through the scheduler, and the close still ends; one that ends by an
// interruption alone is reported the same way, so it answers `Defect` too. The close is
// uninterruptible: an interrupt that lands while a finalizer runs would replace the close's exit,
// and the scope, closed by then, would report nothing to a later close.
const closeScope = <A>(
  shared: InstanceState<A>,
  scope: Scope.Closeable,
  at: Occurrence
): Effect.Effect<WorkEnd> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const closed = yield* Effect.exit(Scope.close(scope, Exit.void));
      if (Exit.isSuccess(closed)) {
        return "Success";
      }
      died(shared, Cause.squash(closed.cause), at);
      return "Defect";
    })
  );

// Ends one run of a live body: ends its subscriptions, interrupts its fiber, closes its scope,
// and answers how that scope's close ended.
const stopLive = <A>(
  shared: InstanceState<A>,
  run: LiveRun,
  at: Occurrence
): Effect.Effect<WorkEnd> =>
  Effect.gen(function* () {
    shared.channels.end(run.owner);
    yield* Fiber.interrupt(run.fiber);
    return yield* closeScope(shared, run.scope, at);
  });

// Starts a run of the live body in a fiber and a scope of its own. The run before it is stopped
// first, uninterruptibly, in the new run's fiber, so two runs never overlap and an interrupt of
// the new run waits for the old one's cleanup; the old run's subscriptions stop receiving at
// once. A defect is reported, ends the run's subscriptions, and closes the run's scope, where a
// finalizer that dies is reported too; an interrupt is the run's end and reports nothing, unless
// the body's own cleanup died under it, whose defect is reported when the run's fiber ends.
/** Starts the node's live body on the current incarnation; see the comment above. */
export const startLive = <A>(shared: InstanceState<A>): void => {
  const { realm, context, channels, trace, spans, options } = shared;
  const live = options.live;
  const incarnation = shared.current;
  const { phase } = shared.cell;
  if (live === undefined || incarnation === undefined || !hasValue(phase)) {
    return;
  }
  const previous = incarnation.live;
  if (previous !== undefined) {
    channels.detach(previous.owner);
  }
  const scope = Scope.makeUnsafe();
  const owner = channels.owner();
  incarnation.liveRuns += 1;
  const run = incarnation.liveRuns;
  const number = incarnation.lifetime.number;
  trace.liveStarted(number, run);
  // How the body ended, when it failed or was interrupted: the handler below makes the fiber
  // succeed either way.
  let ended: WorkEnd | undefined;
  // The run's report names the span it ran in, noted as the body starts.
  let span: Tracer.AnySpan | undefined;
  const at = (): Occurrence => liveAt(number, run, span);
  // The span is inside the handler, so it ends with the body's own cause.
  const body = Effect.catchCause(
    spans.live(
      noteSpan(
        spans,
        (current) => {
          span = current;
        },
        Scope.provide(
          Effect.provideService(
            live.body({
              ...bodyContext(shared, options, incarnation, phase.value),
              update: updateOf(realm),
              subscribe: channels.subscribeIn(owner),
            }),
            RealmService,
            realm
          ),
          scope
        )
      ),
      number,
      run
    ),
    (cause) => {
      ended = workEndOf(toJobExit(Exit.failCause(cause)));
      return Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.andThen(
            Effect.sync(() => {
              died(shared, Cause.squash(cause), at());
              channels.end(owner);
            }),
            closeScope(shared, scope, at())
          );
    }
  );
  const fiber = fork(
    context,
    previous === undefined
      ? body
      : Effect.andThen(
          Effect.uninterruptible(
            stopLive(shared, previous, liveAt(number, previous.run, undefined))
          ),
          body
        )
  );
  // Always observed, as acquire and call are, so a reader that attached after the start still
  // reads the end; the emit checks for a reader, so a run no one reads builds no event.
  fiber.addObserver((exit) => {
    // An interrupted body skips the handler above, so its exit is read here the same way: a
    // cleanup that died under the interrupt ends the run as `Defect`, and its defect is reported
    // here, since the handler that reports the others never ran.
    if (ended === undefined && Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      died(shared, Cause.squash(exit.cause), at());
    }
    trace.liveEnded(number, run, ended ?? workEndOf(toJobExit(exit)));
  });
  incarnation.live = { run, scope, owner, fiber };
};

// Ends an incarnation's lifetime: the closes of its dependencies stop waiting on it, and its links
// leave the dependents of what it read. A close given up on at its limit ends it first, and its
// cleanup, which goes on, ends it again later, so the second time does nothing.
const endLifetime = (ending: Incarnation): void => {
  if (!Deferred.isDoneUnsafe(ending.lifetime.closed)) {
    Deferred.doneUnsafe(ending.lifetime.closed, Exit.void);
    unlinkEnded(ending.lifetime);
  }
};

// How far a close has got, for the limit that times it: `stopped` once its call, acquire and live
// body have stopped, and `finalizing` once its dependents have closed and its finalizers start.
interface CloseMarks {
  readonly stopped: Deferred.Deferred<void>;
  readonly finalizing: Deferred.Deferred<void>;
}

// Ends an incarnation: ends its acquire's and its live run's subscriptions, interrupts its call's
// body and its acquire, stops its live body, waits for every linked dependent's close, then closes
// its scope. Every subscription ends before the close waits on anything, since an interrupted
// body's cleanup may wait on a consumer that completes only once its queue ends. A finalizer that
// dies is reported through the scheduler, and the close still ends, so a defect in cleanup never
// leaves the cell `Closing`; the close answers `Defect` when a finalizer of its live run or of
// its scope died, and `Success` otherwise.
const closeIncarnation = <A>(
  shared: InstanceState<A>,
  ending: Incarnation,
  call: Running | undefined,
  dependentsClosed: ReadonlyArray<Deferred.Deferred<void>>,
  at: Occurrence,
  marks: CloseMarks
): Effect.Effect<WorkEnd> =>
  Effect.gen(function* () {
    shared.channels.end(ending.owner);
    if (ending.live !== undefined) {
      shared.channels.end(ending.live.owner);
    }
    if (call !== undefined) {
      yield* Fiber.interrupt(call.fiber);
    }
    if (ending.fiber !== undefined) {
      yield* Fiber.interrupt(ending.fiber);
    }
    const liveEnd =
      ending.live === undefined
        ? "Success"
        : yield* stopLive(shared, ending.live, liveAt(at.incarnation, ending.live.run, at.span));
    Deferred.doneUnsafe(marks.stopped, Exit.void);
    yield* Effect.forEach(dependentsClosed, Deferred.await, { discard: true });
    // A dependent's close resumes this fiber on its own stack, so a chain of closes would nest
    // one stack frame set per level and overflow; going on in a task of its own keeps it flat.
    if (dependentsClosed.length > 0) {
      yield* Effect.yieldNow;
    }
    Deferred.doneUnsafe(marks.finalizing, Exit.void);
    const scopeEnd = yield* closeScope(shared, ending.scope, at);
    endLifetime(ending);
    return liveEnd === "Defect" ? liveEnd : scopeEnd;
  });

// Runs an incarnation's close under the instance's close limit, when it has one. The limit times
// the close's own work, stopping what runs and then its finalizers, and not the wait for its
// dependents, whose closes each have a limit of their own. Past it the close is given up on: the
// overrun is reported as a `TimedOut` defect, the incarnation's lifetime ends so its dependencies
// close and its readers reach the next incarnation, and the close answers `Defect`. Its cleanup
// goes on in a fiber of its own, which nothing waits for, `stop` included.
const closeWithin = <A>(
  shared: InstanceState<A>,
  ending: Incarnation,
  call: Running | undefined,
  dependentsClosed: ReadonlyArray<Deferred.Deferred<void>>,
  at: Occurrence
): Effect.Effect<WorkEnd> =>
  Effect.gen(function* () {
    const limit = shared.options.closeTimeout;
    const marks: CloseMarks = {
      stopped: Deferred.makeUnsafe<void>(),
      finalizing: Deferred.makeUnsafe<void>(),
    };
    const closing = closeIncarnation(shared, ending, call, dependentsClosed, at, marks);
    if (limit === undefined) {
      return yield* closing;
    }
    // A close that died before a mark still lets the wait for that mark end, so its defect is
    // what the join below answers.
    const work = yield* Effect.forkDetach(
      Effect.ensuring(
        closing,
        Effect.sync(() => {
          Deferred.doneUnsafe(marks.stopped, Exit.void);
          Deferred.doneUnsafe(marks.finalizing, Exit.void);
        })
      )
    );
    const [spent, stopped] = yield* Effect.timed(
      Effect.timeoutOption(Deferred.await(marks.stopped), limit)
    );
    if (Option.isSome(stopped)) {
      yield* Deferred.await(marks.finalizing);
      const ended = yield* Effect.timeoutOption(Fiber.join(work), Duration.subtract(limit, spent));
      if (Option.isSome(ended)) {
        return ended.value;
      }
    }
    died(shared, new TimedOut({ timeout: limit }), at);
    endLifetime(ending);
    return "Defect";
  });

// A dependency read's answer, and the instance it was issued to.
interface ReadFrom {
  readonly linked: Linked<unknown>;
  readonly instance: Instance<unknown>;
}

// Reads the dependency's instance that `instance` resolves as the read registers, linked to `self`,
// and answers with the instance too, so the view it makes reaches the one the read was issued to.
// A runtime that stopped resolves none, which interrupts the acquire.
const readFrom = (
  instance: () => Instance<unknown> | undefined,
  self: Link
): Effect.Effect<ReadFrom, ReadError> =>
  requestOn<ReadFrom>(
    instance,
    (each) => (resume) =>
      each.readRequest(self)((answer) =>
        resume(Effect.map(answer, (linked) => ({ linked, instance: each })))
      ),
    Effect.interrupt
  );

// Reads every dependency at once, each read linked to `self`. A dependency that failed or died
// fails the acquire with `DependencyFailed`, holding its failure or its defect; one interrupted
// interrupts it.
const views = <A>(
  shared: InstanceState<A>,
  self: Link
): Effect.Effect<ErasedViews, DependencyFailed> => {
  const resolve = shared.options.dependencies;
  if (resolve === undefined) {
    return Effect.succeed(noDependencies);
  }
  return Effect.flatMap(resolve(), (resolved) =>
    Effect.map(
      Effect.forEach(
        resolved,
        ({ declaredAs, name, instance, operations: names, refreshes, declaresParams }) =>
          Effect.matchEffect(readFrom(instance, self), {
            onFailure: (error) => {
              // The dependent met the dependency's occurrence, so it is answered with its report.
              const failed = (failure: unknown) => {
                const dependencyFailed = new DependencyFailed({ dependency: name, failure });
                // A silenced occurrence is copied as silenced, so the dependent files none.
                fileAlso(dependencyFailed, error);
                return Effect.fail(dependencyFailed);
              };
              switch (error._tag) {
                case "Failed":
                  return failed(error.failure);
                case "Defect":
                  return failed(error.defect);
                case "Interrupted":
                  return Effect.interrupt;
              }
            },
            // The view's pinned work goes to the instance the read was issued to.
            onSuccess: ({ linked: { value, incarnation }, instance: target }) => {
              // The value an incarnation holds is its node instance, which holds its result.
              const view: ErasedView = {
                result: (value as NodeBase).result,
                node: value as NodeBase,
                operations: Object.fromEntries(
                  names.map((operation) => [
                    operation,
                    (input: unknown) =>
                      takingInput(input, (taken) =>
                        target.callPinned(incarnation, operation, taken ?? noValue)
                      ),
                  ])
                ),
                params: target.params,
                validity: target.validity(incarnation),
              };
              if (!refreshes) {
                return Effect.succeed([declaredAs, view] as const);
              }
              // A dependency that declares a refresh offers it, pinned as its operations are.
              const refreshing: ErasedView = {
                ...view,
                refresh: (aimed?: unknown) =>
                  takingParams(declaresParams, aimed, (taken) =>
                    target.refreshPinned(incarnation, taken)
                  ),
              };
              return Effect.succeed([declaredAs, refreshing] as const);
            },
          }),
        { concurrency: "unbounded" }
      ),
      (entries) => Object.freeze(Object.fromEntries(entries))
    )
  );
};

// The node's own operations as its instance calls them: each takes its input as a handle's does,
// and reaches the incarnation it was constructed for, as a dependency view's do.
const ownOperations = <A>(
  shared: InstanceState<A>,
  incarnation: number
): Readonly<Record<string, (input?: unknown) => Effect.Effect<unknown, unknown>>> =>
  Object.fromEntries(
    Array.from(shared.operations.keys(), (name) => [
      name,
      (input?: unknown) =>
        takingInput(input, (taken) =>
          Effect.suspend(
            () =>
              shared.self?.callPinned(incarnation, name, taken ?? noValue) ??
              Effect.die(new Error(`frond: ${name} was called on an instance not made yet`))
          )
        ),
    ])
  );

/** Starts an acquire as `job`, in a new incarnation; see the comment above. */
export const startAcquire = <A>(shared: InstanceState<A>, jobs: Jobs, job: number): void => {
  const { realm, context, channels, trace, spans, options } = shared;
  const scope = Scope.makeUnsafe();
  const acquiredWith = shared.params.value;
  const lifetime: Lifetime = {
    number: shared.cell.incarnation,
    closed: Deferred.makeUnsafe<void>(),
    ended: false,
    unlinks: [],
  };
  const self: Link = {
    lifetime,
    evict: (commits) => {
      jobs.apply({ _tag: "Evict", reason: "Evicted", incarnation: lifetime.number }, commits);
    },
  };
  const owner = channels.owner();
  // The span the acquire ran in, which its report names.
  let span: Tracer.AnySpan | undefined;
  const incarnation: Incarnation = {
    scope,
    owner,
    lifetime,
    bodyStarted: false,
    dependencies: noDependencies,
    live: undefined,
    liveRuns: 0,
    fiber: undefined,
  };
  // The body starts once every dependency is read: until then the acquire runs no author code
  // but the declaration, and an interrupt of an unstarted acquire still reaches it.
  const acquiring = fork(
    context,
    spans.acquire(
      noteSpan(
        spans,
        (current) => {
          span = current;
        },
        Scope.provide(
          Effect.flatMap(views(shared, self), (dependencies) =>
            Effect.suspend(() => {
              incarnation.bodyStarted = true;
              incarnation.dependencies = dependencies;
              // The node class is constructed once the acquire answers, in the same fiber and
              // scope, so its finalizers close with the incarnation and a throw fails the acquire.
              return Effect.flatMap(
                options.acquire({
                  key: options.key,
                  dependencies,
                  params: acquiredWith,
                  realm,
                  publish: channels.publish,
                  subscribe: channels.subscribeIn(owner),
                }),
                (result) =>
                  construct(options.node ?? NodeBase, {
                    name: options.name ?? "",
                    key: options.key,
                    params: paramsOf(shared),
                    result,
                    dependencies,
                    operations: ownOperations(shared, lifetime.number),
                    realm,
                    scope,
                  })
              );
            })
          ),
          scope
        )
      ),
      lifetime.number,
      job
    )
  );
  incarnation.fiber = acquiring;
  shared.current = incarnation;
  shared.unended = incarnation;
  trace.acquireStarted(lifetime.number, job);
  acquiring.addObserver((exit) => {
    incarnation.fiber = undefined;
    const settled = toJobExit(exit);
    shared.reports.settled(settled, exit, {
      kind: "acquire",
      job,
      call: null,
      run: null,
      incarnation: lifetime.number,
      span,
    });
    trace.acquireEnded(lifetime.number, job, workEndOf(settled));
    jobs.post({ _tag: "Settled", job, exit: settled });
  });
};

/**
 * Interrupts the current acquire and the running call, each only if its body has not started,
 * running no author code.
 */
export const interruptUnstarted = <A>(shared: InstanceState<A>): void => {
  const current = shared.current;
  if (current !== undefined && !current.bodyStarted) {
    current.fiber?.interruptUnsafe();
  }
  // Read after the acquire's interrupt, which may run its observers synchronously.
  const running = shared.running;
  if (running !== undefined && !running.bodyStarted) {
    running.fiber.interruptUnsafe();
  }
};

// An unstarted acquire or body is interrupted on the job's stack, before it can enter author
// code. A close waits for nothing runtime-wide. Its fiber interrupts a started acquire, then
// closes its scope and reports Closed; a started body is interrupted and awaited first, so no
// body outlives the scope it runs in. The incarnation is cleared when the close ends, just before
// Closed is posted, and the close fiber ends once Closed has been stepped; the kernel starts the
// next incarnation only after Closed.
/** Ends the current incarnation as `job`, in a close fiber of its own; see the comment above. */
export const startClose = <A>(shared: InstanceState<A>, jobs: Jobs, job: number): void => {
  const { channels, trace, spans } = shared;
  const ending = shared.current;
  const call = shared.running;
  const number = ending?.lifetime.number ?? shared.cell.incarnation;
  trace.closeStarted(number, job);
  pruneDependents(shared);
  // The dependents linked now; a cascade this job carries next ends each one that has not ended.
  const dependentsClosed = Array.from(
    shared.dependents ?? [],
    (link) => link.lifetime.closed
  ).filter((closed) => !Deferred.isDoneUnsafe(closed));
  interruptUnstarted(shared);
  if (ending !== undefined) {
    channels.detach(ending.owner);
    if (ending.live !== undefined) {
      channels.detach(ending.live.owner);
    }
  }
  // Where the close happened; `span` is the close's own span, when one is open.
  const closeAt = (span: Tracer.AnySpan | undefined): Occurrence => ({
    kind: "close",
    job,
    call: null,
    run: null,
    incarnation: number,
    span,
  });
  // A close with no incarnation to end runs no finalizer, so it ends as `Success`.
  const close = (span: Tracer.AnySpan | undefined): Effect.Effect<WorkEnd> =>
    ending === undefined
      ? Effect.succeed<WorkEnd>("Success")
      : closeWithin(shared, ending, call, dependentsClosed, closeAt(span));
  trackClose(
    shared,
    Effect.gen(function* () {
      // The span ends as the close does: a finalizer that died was caught and reported, so the
      // span ends with a success even when the close answers `Defect`.
      let begun = false;
      const spanned = yield* Effect.exit(
        spans.close(
          Effect.withFiber((fiber) => {
            begun = true;
            // The close's span, when the runtime opened one.
            return close(
              spans === noSpans
                ? undefined
                : Context.getOrUndefined(fiber.context, Tracer.ParentSpan)
            );
          }),
          number,
          job
        )
      );
      // Only the app's tracer fails the span itself, as it opens or ends it. That is reported,
      // and the close still ends: it runs without a span when it never began, and its lifetime
      // ends when it began, so neither leaves the instance closing for good.
      let end: WorkEnd;
      if (Exit.isSuccess(spanned)) {
        end = spanned.value;
      } else {
        died(shared, Cause.squash(spanned.cause), closeAt(undefined));
        if (begun) {
          if (ending !== undefined) {
            endLifetime(ending);
          }
          end = "Defect";
        } else {
          end = yield* close(undefined);
        }
      }
      shared.current = undefined;
      trace.closeEnded(number, job, end);
      // The close ends once its Closed has been stepped, so whatever waits for the close fiber,
      // the instance's scope and through it `stop`, answers only after that job's state write.
      yield* jobs.stepped({ _tag: "Closed", job });
    }),
    closeAt(undefined)
  );
};
