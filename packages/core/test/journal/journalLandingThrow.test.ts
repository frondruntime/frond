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
