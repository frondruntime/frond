// The helpers the runtime tests share: a host whose failures are collected, a few turns for the
// forked fibers, and a gate a test opens and releases.
import { Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit } from "effect";
import type { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";

/**
 * A runtime whose reports are collected, so a test can say what failed loudly, with the sinks a
 * test hands it, and the scheduler it runs its jobs on.
 */
export const host = (realm: Realm = Realm.make(), sinks: ReadonlyArray<Frond.Sink> = []) => {
  const failures: Array<unknown> = [];
  const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
  const runtime = Effect.runSync(
    makeRuntime({ closeTimeout: "30 seconds", realm, scheduler, sinks })
  );
  return { realm, runtime, failures, scheduler };
};

/** Lets the forked fibers and the scheduler's tasks run for a while. */
export const turns = Effect.gen(function* () {
  for (let index = 0; index < 20; index += 1) {
    yield* Effect.yieldNow;
  }
});

export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** Why a read or a call ended without a value. */
export const errorOf = <A>(effect: Effect.Effect<A, Frond.ReadError>): Promise<Frond.ReadError> =>
  run(Effect.flip(effect));

export const open = (): Deferred.Deferred<void> => Deferred.makeUnsafe<void>();
export const release = (gate: Deferred.Deferred<void>): void => {
  Deferred.doneUnsafe(gate, Exit.void);
};
