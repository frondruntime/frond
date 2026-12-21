import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeScheduler, type Scheduler } from "../../src/kernel/scheduler";
import { type Instance, type InstanceOptions, newInstance } from "../../src/runtime/instance";
import type { Projection } from "../../src/runtime/projection";
import { readyResult } from "../readyResult";
import { turns } from "./runtimeTestFixtures";

interface Host {
  readonly realm: Realm;
  readonly scheduler: Scheduler;
}

/**
 * Makes an instance with a close set and a job count of its own in the caller's scope, standing in
 * for the runtime that owns an instance. Closing that scope disposes it and waits for every close
 * it ordered, so no acquire's finalizer outlives the scope.
 */
const makeInstance = <A, E>(
  options: Omit<InstanceOptions<A, E>, "closes" | "mint">
): Effect.Effect<Instance<A>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<never>();
    const closes = new Set<Fiber.Fiber<void>>();
    let minted = 0;
    const mint = (): number => {
      minted += 1;
      return minted;
    };
    const instance = newInstance<A, E>({ ...options, closes, mint }, context);
    // The dispose job starts every close the instance still owes, so once it has run, `closes`
    // holds each one: the finalizer waits for its own job and its own closes, nothing wider.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* instance.dispose;
        yield* Effect.forEach([...closes], Fiber.await, { discard: true });
      })
    );
    return instance;
  });

/**
 * Runs `body` with one realm and one scheduler, in a scope that disposes every instance the body
 * made and waits for their closes, then checks what failed loudly: by default, nothing.
 */
const withHost = async (
  body: (host: Host) => Effect.Effect<void, unknown, Scope.Scope>,
  failed: (failures: ReadonlyArray<unknown>) => void = (failures) => expect(failures).toEqual([]),
  realm: Realm = Realm.make()
): Promise<void> => {
  const failures: Array<unknown> = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeScheduler((error) => failures.push(error));
        yield* body({ realm, scheduler });
      })
    )
  );
  failed(failures);
};

const stateOf = <A>(realm: Realm, instance: Instance<A>): Projection<unknown> =>
  readyResult(Realm.untracked(realm, (read) => read(instance.state)));

/** Answers once a job posted now has run and every output queued before its own has run. */
const settled = (scheduler: Scheduler): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    scheduler.post(
      "Settle",
      () => [],
      () => resume(Effect.void)
    );
  });

/** Signals once the scope it runs in closes. */
const released = (signal: Deferred.Deferred<void>): Effect.Effect<void, never, Scope.Scope> =>
  Effect.addFinalizer(() => Deferred.succeed(signal, undefined));

describe("acquire and read", () => {
  test("two reads of an idle instance share one acquire and both read its value", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        let acquires = 0;
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () =>
            Effect.sync(() => {
              acquires += 1;
              return 42;
            }),
        });
        expect(stateOf(realm, instance)).toEqual({ _tag: "Idle" });
        const values = yield* Effect.all([instance.read, instance.read], {
          concurrency: "unbounded",
        });
        expect(values.map((node) => node.result)).toEqual([42, 42]);
        expect(acquires).toBe(1);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Ready", value: 42 });
      })
    ));

  test("a failed acquire answers every reader the failure and closes its scope", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closed = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.andThen(released(closed), Effect.fail("boom")),
        });
        const errors = yield* Effect.all([Effect.flip(instance.read), Effect.flip(instance.read)], {
          concurrency: "unbounded",
        });
        expect(errors).toEqual([
          { _tag: "Failed", failure: "boom" },
          { _tag: "Failed", failure: "boom" },
        ]);
        yield* Deferred.await(closed);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Failed", failure: "boom" });
      })
    ));

  test("a reader resumes only after the state box reads Ready", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.succeed(7),
        });
        const stop = Realm.watch(
          realm,
          (read) => read(instance.state)._tag,
          (tag) => {
            log.push(tag);
          }
        );
        const value = (yield* instance.read).result;
        log.push(`answered ${value}`);
        stop();
        expect(log).toEqual(["Pending", "Ready", "answered 7"]);
      })
    ));

  test("the last reader leaving leaves the attempt running, and its value lands", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        const gate = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(gate);
              return 7;
            }),
        });
        const reader = yield* Effect.forkChild(instance.read);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(reader);
        yield* settled(scheduler);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Pending" });
        yield* Deferred.succeed(gate, undefined);
        yield* settled(scheduler);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Ready", value: 7 });
      })
    ));

  test("a Ready instance with no readers stays Ready", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.succeed("v"),
        });
        expect((yield* instance.read).result).toBe("v");
        yield* settled(scheduler);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Ready", value: "v" });
      })
    ));

  test("an evict during the acquire fences its late result, and the next read makes new boxes", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const boxes: Array<Box<number>> = [];
        const started = Deferred.makeUnsafe<void>();
        const finish = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          // Uninterruptible, so the first attempt settles with a real Success after the evict and
          // only the job stamp keeps it out of the state.
          acquire: () =>
            Effect.uninterruptible(
              Effect.gen(function* () {
                const own = Box.make(realm, boxes.length + 1);
                boxes.push(own);
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(finish);
                return own;
              })
            ),
        });
        const seen: Array<Projection<{ readonly result: Box<number> }>> = [];
        const stop = Realm.watch(
          realm,
          (read) => read(instance.state),
          (projection) => {
            seen.push(projection);
          }
        );
        const reader = yield* Effect.forkChild(Effect.flip(instance.read));
        yield* Deferred.await(started);
        yield* instance.evict;
        expect(yield* Fiber.join(reader)).toEqual({ _tag: "Interrupted", reason: "Evicted" });
        yield* Deferred.succeed(finish, undefined);

        const current = (yield* instance.read).result;
        stop();
        const [first, second] = boxes;
        expect(boxes.length).toBe(2);
        expect(current).toBe(second as Box<number>);
        expect(
          seen.some(
            (projection) => projection._tag === "Ready" && projection.value.result === first
          )
        ).toBe(false);
      })
    ));

  test("an acquire that interrupts itself returns to Idle and closes its scope", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closed = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.andThen(released(closed), Effect.interrupt),
        });
        expect(yield* Effect.flip(instance.read)).toEqual({
          _tag: "Interrupted",
          reason: "AcquireInterrupted",
        });
        yield* Deferred.await(closed);
        yield* settled(scheduler);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Idle" });
      })
    ));

  test("a dispose during the acquire answers the reader Stopped and closes the attempt", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        const closed = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () =>
            Effect.gen(function* () {
              yield* released(closed);
              yield* Deferred.succeed(started, undefined);
              return yield* Effect.never;
            }),
        });
        const reader = yield* Effect.forkChild(Effect.flip(instance.read));
        yield* Deferred.await(started);
        yield* instance.dispose;
        expect(yield* Fiber.join(reader)).toEqual({ _tag: "Interrupted", reason: "Stopped" });
        yield* Deferred.await(closed);
        expect(yield* Effect.flip(instance.read)).toEqual({
          _tag: "Interrupted",
          reason: "Stopped",
        });
      })
    ));

  test("a finalizer that dies still ends the close, and the next read acquires again", () =>
    withHost(
      ({ realm, scheduler }) =>
        Effect.gen(function* () {
          const finalizing = Deferred.makeUnsafe<void>();
          let acquires = 0;
          const instance = yield* makeInstance({
            realm,
            scheduler,
            acquire: () =>
              Effect.gen(function* () {
                acquires += 1;
                if (acquires === 1) {
                  yield* Effect.addFinalizer(() =>
                    Effect.andThen(
                      Deferred.succeed(finalizing, undefined),
                      Effect.die("close defect")
                    )
                  );
                }
                return acquires;
              }),
          });
          expect((yield* instance.read).result).toBe(1);
          yield* instance.evict;
          yield* Deferred.await(finalizing);
          expect((yield* instance.read).result).toBe(2);
        }),
      (failures) => expect(failures).toEqual(["close defect"])
    ));

  test("an acquire that interrupts itself finishes its cleanup before the next one starts", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closing = Deferred.makeUnsafe<void>();
        const finishClose = Deferred.makeUnsafe<void>();
        let acquires = 0;
        let closed = false;
        let overlapped = false;
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () =>
            Effect.gen(function* () {
              acquires += 1;
              if (acquires === 1) {
                yield* Effect.addFinalizer(() =>
                  Effect.gen(function* () {
                    yield* Deferred.succeed(closing, undefined);
                    yield* Deferred.await(finishClose);
                    closed = true;
                  })
                );
                return yield* Effect.interrupt;
              }
              overlapped = !closed;
              return 2;
            }),
        });
        expect(yield* Effect.flip(instance.read)).toEqual({
          _tag: "Interrupted",
          reason: "AcquireInterrupted",
        });
        yield* Deferred.await(closing);
        const reader = yield* Effect.forkChild(instance.read);
        yield* turns;
        yield* Deferred.succeed(finishClose, undefined);
        expect((yield* Fiber.join(reader)).result).toBe(2);
        expect(overlapped).toBe(false);
      })
    ));

  test("a watcher that throws during an evict still closes the incarnation", async () => {
    let releases = 0;
    const realm = Realm.make({
      onError: (error) => {
        throw error;
      },
    });
    await withHost(
      ({ scheduler }) =>
        Effect.gen(function* () {
          const owner = Scope.makeUnsafe();
          const instance = yield* Scope.provide(
            makeInstance({
              realm,
              scheduler,
              acquire: () =>
                Effect.andThen(
                  Effect.addFinalizer(() =>
                    Effect.sync(() => {
                      releases += 1;
                    })
                  ),
                  Effect.succeed(1)
                ),
            }),
            owner
          );
          expect((yield* instance.read).result).toBe(1);
          const stop = Realm.watch(
            realm,
            (read) => read(instance.state)._tag,
            (tag) => {
              if (tag === "Idle") {
                throw new Error("watch defect");
              }
            }
          );
          yield* instance.evict;
          stop();
          yield* Scope.close(owner, Exit.void);
          expect(releases).toBe(1);
        }),
      (failures) => expect(failures).toHaveLength(1),
      realm
    );
  });

  // The reader posts its Demand and installs its cleanup in one step, then suspends: interrupted
  // there, before the Demand job has run, its demand starts nothing.
  test("a reader interrupted after its Demand is posted, before its job runs, starts nothing", () =>
    withHost(({ realm, scheduler: host }) =>
      Effect.gen(function* () {
        let demandPosted = false;
        const scheduler: Scheduler = {
          ...host,
          post: (label, job, done) => {
            host.post(label, job, done);
            if (label === "Demand") {
              demandPosted = true;
            }
          },
        };
        const instance = yield* makeInstance({ realm, scheduler, acquire: () => Effect.never });
        const reader = Effect.runFork(instance.read);
        expect(demandPosted).toBe(true);
        yield* Fiber.interrupt(reader);
        yield* turns;
        yield* settled(scheduler);
        expect(stateOf(realm, instance)).toEqual({ _tag: "Idle" });
      })
    ));

  test("closing the scope that made the scheduler and the instance releases the acquire", async () => {
    let releases = 0;
    const owner = Scope.makeUnsafe("parallel");
    await Effect.runPromise(
      Scope.provide(
        Effect.gen(function* () {
          const scheduler = yield* makeScheduler();
          const instance = yield* makeInstance({
            realm: Realm.make(),
            scheduler,
            acquire: () =>
              Effect.andThen(
                Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    releases += 1;
                  })
                ),
                Effect.succeed(1)
              ),
          });
          expect((yield* instance.read).result).toBe(1);
        }),
        owner
      )
    );
    await Effect.runPromise(Scope.close(owner, Exit.void));
    expect(releases).toBe(1);
  });

  // A reader resumes from an output, once the job that answered it has returned, never on its
  // stack: what its continuation does cannot meet a job half done.
  test("a reader's continuation never runs on a job's stack", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.succeed(1),
        });
        const value = (yield* instance.read).result;
        expect({ value, running: scheduler.running() }).toEqual({ value: 1, running: undefined });
      })
    ));

  // A close waits for nothing runtime-wide: another fiber that keeps the queue busy does not hold
  // an incarnation's cleanup.
  test("an outside fiber that keeps posting does not hold a close", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closed = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.andThen(released(closed), Effect.succeed(1)),
        });
        expect((yield* instance.read).result).toBe(1);
        let ticks = 0;
        const ticker = yield* Effect.forkChild(
          Effect.gen(function* () {
            for (; ticks < 500; ticks += 1) {
              scheduler.post("Tick", () => []);
              yield* Effect.yieldNow;
            }
          })
        );
        yield* instance.evict;
        yield* Deferred.await(closed);
        const at = ticks;
        yield* Fiber.interrupt(ticker);
        expect(at).toBeLessThan(50);
      })
    ));

  // A resumed reader runs inside its answer job's task, so a reader that reads again without
  // yielding posts from there. Its next read is a task of its own behind whatever already waits,
  // so such a reader does not hold another instance's close.
  test("a reader that reads in a loop without yielding does not hold a close", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closed = Deferred.makeUnsafe<void>();
        const busy = yield* makeInstance({ realm, scheduler, acquire: () => Effect.succeed(1) });
        const victim = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.andThen(released(closed), Effect.succeed(2)),
        });
        expect((yield* busy.read).result).toBe(1);
        expect((yield* victim.read).result).toBe(2);
        let reads = 0;
        const reader = yield* Effect.forkChild(
          Effect.gen(function* () {
            for (; reads < 500; reads += 1) {
              yield* busy.read;
            }
          })
        );
        // The reader posts its first read before the evict is posted.
        yield* Effect.yieldNow;
        yield* victim.evict;
        yield* Deferred.await(closed);
        const at = reads;
        yield* Fiber.interrupt(reader);
        expect(at).toBeLessThan(50);
      })
    ));

  // Each job is a dispatcher task of its own, so a job that posts the next one puts it behind
  // whatever already waits, such as another instance's close.
  test("a job that keeps posting jobs does not hold a close", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const closed = Deferred.makeUnsafe<void>();
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.andThen(released(closed), Effect.succeed(1)),
        });
        expect((yield* instance.read).result).toBe(1);
        let ticks = 0;
        const tick = (): ReadonlyArray<() => void> => {
          ticks += 1;
          if (ticks < 500) {
            scheduler.post("Tick", tick);
          }
          return [];
        };
        scheduler.post("Tick", tick);
        yield* instance.evict;
        yield* Deferred.await(closed);
        expect(ticks).toBeLessThan(50);
        yield* settled(scheduler);
      })
    ));

  // A test clock tracks the tasks its wake schedules. A job is posted as a task of its own from the
  // poster's stack, so it is tracked even while other work already waits on the dispatcher.
  test("one adjust of the test clock settles a wake queued behind other reads", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.scoped(
          Effect.gen(function* () {
            const realm = Realm.make();
            const scheduler = yield* makeScheduler();
            const busy = yield* makeInstance({
              realm,
              scheduler,
              acquire: () => Effect.succeed(1),
            });
            expect((yield* busy.read).result).toBe(1);
            const instance = yield* makeInstance({
              realm,
              scheduler,
              acquire: () => Effect.andThen(Effect.sleep("1 second"), Effect.succeed(42)),
            });
            let reads = 0;
            const reader = yield* Effect.forkChild(
              Effect.gen(function* () {
                for (let index = 0; index < 2; index += 1) {
                  yield* instance.read;
                  reads += 1;
                  yield* instance.evict;
                }
              })
            );
            // The first acquire reaches its sleep before the other reads are queued.
            yield* turns;
            const others = Array.from({ length: 100 }, () => Effect.runFork(busy.read));
            yield* TestClock.adjust("2 seconds");
            const at = reads;
            yield* Fiber.interrupt(reader);
            yield* Effect.forEach(others, Fiber.await, { discard: true });
            expect(at).toBe(2);
          })
        ),
        TestClock.layer()
      )
    ));

  // A reader resumes right after the job that answered it, before any job posted meanwhile: an
  // eviction a watcher posts when the cell turns Ready runs after the reader has its value.
  test("a reader resumes before an evict its answer's watcher posted", () =>
    withHost(({ realm, scheduler }) =>
      Effect.gen(function* () {
        const instance = yield* makeInstance({
          realm,
          scheduler,
          acquire: () => Effect.succeed(42),
        });
        const stop = Realm.watch(
          realm,
          (read) => read(instance.state)._tag,
          (tag) => {
            if (tag === "Ready") {
              Effect.runFork(instance.evict);
            }
          }
        );
        const value = (yield* instance.read).result;
        const atResume = Realm.untracked(realm, (read) => read(instance.state))._tag;
        stop();
        yield* settled(scheduler);
        expect(value).toBe(42);
        expect(atResume).toBe("Ready");
        expect(Realm.untracked(realm, (read) => read(instance.state))._tag).toBe("Idle");
      })
    ));

  test("one adjust of the test clock carries a read through an evict to the next acquire", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.scoped(
          Effect.gen(function* () {
            const realm = Realm.make();
            const scheduler = yield* makeScheduler();
            let acquires = 0;
            const instance = yield* makeInstance({
              realm,
              scheduler,
              acquire: () =>
                Effect.andThen(
                  Effect.sleep("1 second"),
                  Effect.sync(() => {
                    acquires += 1;
                    return acquires;
                  })
                ),
            });
            const reader = yield* Effect.forkChild(
              Effect.gen(function* () {
                const first = (yield* instance.read).result;
                yield* instance.evict;
                const second = (yield* instance.read).result;
                return [first, second];
              })
            );
            // The first acquire reaches its sleep; everything after it runs inside the adjust.
            yield* turns;
            yield* TestClock.adjust("2 seconds");
            expect(stateOf(realm, instance)).toEqual({ _tag: "Ready", value: 2 });
            expect(yield* Fiber.join(reader)).toEqual([1, 2]);
          })
        ),
        TestClock.layer()
      )
    ));
});
