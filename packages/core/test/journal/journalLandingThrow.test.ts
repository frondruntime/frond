import { expect, test } from "bun:test";
import { Box, Collection, isSorusError, Realm, Source } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";

test("a watcher throwing as a finalizer's inner stage applies leaves the body's failure as the answer", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            yield* Effect.addFinalizer(() =>
              Frond.Journal.stage(
                () =>
                  Frond.Journal.stage((stage) =>
                    Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
                  ),
                { optimistic: true }
              )
            );
            return yield* Effect.fail("offline");
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const desk = runtime.handle(Desk);
  const box = (await Effect.runPromise(desk.read)).result;
  const unwatch = Realm.watch(
    runtime.realm,
    (read) => read(box),
    (value) => {
      if (value === 1) throw new Error("render failed");
    }
  );
  const answer = await Frond.runEffect(desk.operations.save());
  unwatch();
  await Effect.runPromiseExit(runtime.stop);
  expect(Source.peek(box)).toBe(0);
  expect(answer).toEqual({ _tag: "Failure", error: "offline" });
});

test("a recipe that throws in Collection.reconcile on landing owns the answer", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Inbox extends Frond.Node(
    {
      name: "Inbox",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<Box<ReadonlyArray<string>>>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make<ReadonlyArray<string>>(ctx.realm, []));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        send: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  const current = read(ctx.result);
                  const next = Collection.reconcile(current, [...current, "message"], {
                    keyOf: (id) => id,
                    equals: Object.is,
                  });
                  write(ctx.result, next);
                });
                // A live update delivers the same message before the stage lands.
                Realm.update(ctx.realm, (_, write) => write(ctx.result, ["message"]));
              })
            ).pipe(
              Effect.catchCauseIf(
                (cause) => {
                  const error = Cause.squash(cause);
                  return (
                    isSorusError(error, "SorusUsageError") && error.code === "sorus/repeated-key"
                  );
                },
                () => Effect.fail("already received")
              )
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const inbox = runtime.handle(Inbox);
  const answer = await Frond.runEffect(inbox.operations.send());
  await Effect.runPromiseExit(runtime.stop);
  expect(answer).toMatchObject({ _tag: "Defect", defect: { code: "sorus/repeated-key" } });
});

test("an inner apply's watcher cannot take the answer from a sibling root's stopped recipe", async () => {
  const ready = Deferred.makeUnsafe<void>();
  const shown = Deferred.makeUnsafe<void>();
  const full = new Error("full");
  const render = new Error("render failed");
  const errors: unknown[] = [];
  const realm = Realm.make({
    onError(error) {
      errors.push(error);
      if (error === render) throw error;
    },
  });
  const runtime = await Effect.runPromise(
    Frond.Runtime.start({ realm, closeTimeout: "unbounded" })
  );
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            const first = yield* Effect.forkChild(
              Frond.Journal.stage(
                () =>
                  Effect.gen(function* () {
                    yield* Deferred.succeed(ready, undefined);
                    yield* Deferred.await(shown);
                    yield* Frond.Journal.stage((stage) =>
                      Frond.Journal.update(stage, (_, write) => write(ctx.result, 2))
                    );
                  }),
                { optimistic: true }
              )
            );
            yield* Deferred.await(ready);
            yield* Effect.forkChild(
              Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (read, write) => {
                      if (read(ctx.result) >= 2) throw full;
                      write(ctx.result, read(ctx.result) + 1);
                    });
                    yield* Deferred.succeed(shown, undefined);
                    return yield* Effect.never;
                  }),
                { optimistic: true }
              )
            );
            yield* Fiber.await(first);
            return yield* Effect.fail("offline");
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const desk = runtime.handle(Desk);
  const box = (await Effect.runPromise(desk.read)).result;
  const unwatch = Realm.watch(
    realm,
    (read) => read(box),
    (value) => {
      if (value === 2) throw render;
    }
  );
  const answer = await Frond.runEffect(desk.operations.save());
  unwatch();
  await Effect.runPromiseExit(runtime.stop);
  expect(Source.peek(box)).toBe(0);
  expect(errors).toContain(full);
  expect(errors).toContain(render);
  expect(answer).toEqual({ _tag: "Defect", defect: full });
});

test("a recipe's primitive throw on landing owns the answer", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  if (read(ctx.result) > 0) throw "taken";
                  write(ctx.result, 1);
                });
                Realm.update(ctx.realm, (_, write) => write(ctx.result, 5));
              })
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const desk = runtime.handle(Desk);
  const answer = await Frond.runEffect(desk.operations.save());
  const box = (await Effect.runPromise(desk.read)).result;
  const value = Source.peek(box);
  await Effect.runPromiseExit(runtime.stop);
  expect(answer).toEqual({ _tag: "Defect", defect: "taken" });
  expect(value).toBe(5);
});

test("a nonfinite reading thrown on landing owns the answer after recovery", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Meter extends Frond.Node(
    { name: "Meter", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 1));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        increment: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  const reading = read(ctx.result);
                  if (!Number.isFinite(reading)) throw reading;
                  write(ctx.result, reading + 1);
                });
                Realm.update(ctx.realm, (_, write) => write(ctx.result, Number.NaN));
              })
            ).pipe(
              Effect.catchCauseIf(
                (cause) => Number.isNaN(Cause.squash(cause)),
                () => Effect.fail("invalid reading")
              )
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const meter = runtime.handle(Meter);
  const box = (await Effect.runPromise(meter.read)).result;
  const answer = await Frond.runEffect(meter.operations.increment());
  await Effect.runPromise(runtime.stop);
  expect(Source.peek(box)).toBeNaN();
  expect(answer).toEqual({ _tag: "Defect", defect: Number.NaN });
});

test("an opaque body adding context to a caught landing error keeps that context private", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Vault extends Frond.Node(
    { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 1));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        reserve: Frond.Operation(
          function* (ctx, account: string) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  if (read(ctx.result) === 0) throw new Error("empty");
                  write(ctx.result, read(ctx.result) - 1);
                });
                Realm.update(ctx.realm, (_, write) => write(ctx.result, 0));
              })
            ).pipe(
              Effect.catchCause((cause) => {
                const error = Cause.squash(cause);
                if (error instanceof Error) error.message += ` for ${account}`;
                return Effect.failCause(cause);
              })
            );
          },
          { admission: "queue", timeout: "unbounded", defects: "opaque" }
        ),
      },
    }
  ) {}
  const answer = await Frond.runEffect(runtime.handle(Vault).operations.reserve("private account"));
  const stopped = await Effect.runPromiseExit(runtime.stop);
  // The landing throw is also reported, sealed the same way.
  expect(stopped._tag === "Failure" && Cause.pretty(stopped.cause)).not.toContain(
    "private account"
  );
  expect(answer._tag === "Defect" && String(answer.defect)).toBe(
    "OpaqueDefect: Vault.reserve crashed"
  );
});

test("an opaque body can catch its first-run guard and land a fallback", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  class Vault extends Frond.Node(
    { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        reserve: Frond.Operation(
          function* (ctx) {
            const empty = new Error("empty");
            yield* Frond.Journal.stage(
              (outer) =>
                Frond.Journal.stage((inner) =>
                  Frond.Journal.update(inner, (read, write) => {
                    if (read(ctx.result) === 0) throw empty;
                    write(ctx.result, read(ctx.result) - 1);
                  })
                ).pipe(
                  Effect.catchCauseIf(
                    (cause) => Cause.squash(cause) === empty,
                    () => Frond.Journal.update(outer, (_, write) => write(ctx.result, 5))
                  ),
                  Effect.race(Effect.never),
                  Effect.timeout("1 minute")
                ),
              { optimistic: true }
            );
          },
          { admission: "queue", timeout: "unbounded", defects: "opaque" }
        ),
      },
    }
  ) {}
  const vault = runtime.handle(Vault);
  const box = (await Effect.runPromise(vault.read)).result;
  const answer = await Frond.runEffect(vault.operations.reserve());
  await Effect.runPromise(runtime.stop);
  expect(answer._tag).toBe("Success");
  expect(Source.peek(box)).toBe(5);
});
