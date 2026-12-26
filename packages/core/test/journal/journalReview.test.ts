// Regressions found in review: a stage opened after the call ended shows nothing, a finalizer a
// section registers opens a stage of its own, a stage carried past the call drops with its answer,
// a stopped optimistic stage owns a timed-out call's answer, and a late word on a static node is a
// defect.
import { expect, test } from "bun:test";
import { Box, Realm, Source } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";

test("a new guess after the close limit", async () => {
  const run = Effect.runPromise,
    ready = Deferred.makeUnsafe<void>(),
    gate = Deferred.makeUnsafe<void>(),
    done = Deferred.makeUnsafe<void>();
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
            yield* Effect.onInterrupt(
              Effect.andThen(Deferred.succeed(ready, undefined), Effect.never),
              () =>
                Effect.gen(function* () {
                  yield* Deferred.await(gate);
                  yield* Frond.Journal.stage(
                    (stage) => Frond.Journal.update(stage, (_, write) => write(ctx.result, 1)),
                    { optimistic: true }
                  );
                  yield* Deferred.succeed(done, undefined);
                })
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const realm = Realm.make(),
    runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "50 millis" })),
    desk = runtime.handle(Desk),
    box = (await run(desk.read)).result,
    call = Frond.runEffect(desk.operations.save());
  await run(Deferred.await(ready));
  await run(Effect.ignore(runtime.stop));
  await call;
  const seen: number[] = [];
  const off = Realm.watch(
    realm,
    (read) => read(box),
    (value) => {
      seen.push(value);
    }
  );
  await run(Deferred.succeed(gate, undefined));
  await run(Deferred.await(done));
  off();
  expect(seen).toEqual([]);
});
test("call finalizer opens its own stage", async () => {
  const run = Effect.runPromise,
    runtime = await run(Testing.start());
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
            yield* Frond.Journal.stage(() =>
              Effect.addFinalizer(() =>
                Frond.Journal.stage((stage) =>
                  Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
                )
              )
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const desk = runtime.handle(Desk),
    box = (await run(desk.read)).result,
    answer = await Frond.runEffect(desk.operations.save());
  await run(runtime.stop);
  expect([answer._tag, Source.peek(box)]).toEqual(["Success", 1]);
});
test("interruption drops a guess in the acquire scope", async () => {
  const run = Effect.runPromise,
    runtime = await run(Testing.start()),
    ready = Deferred.makeUnsafe<void>();
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ box: Box<number>; scope: Scope.Scope }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return { box: Box.make(ctx.realm, 0), scope: yield* Effect.scope };
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            yield* Effect.forkIn(
              Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (_, write) => write(ctx.result.box, 1));
                    yield* Deferred.succeed(ready, undefined);
                    return yield* Effect.never;
                  }),
                { optimistic: true }
              ),
              ctx.result.scope
            );
            yield* Deferred.await(ready);
            return yield* Effect.interrupt;
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const desk = runtime.handle(Desk),
    { box } = (await run(desk.read)).result;
  await Frond.runEffect(desk.operations.save());
  const shown = Source.peek(box);
  await run(runtime.stop);
  expect(shown).toBe(0);
});
test("replay defect before timeout", () =>
  Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const full = new Error("full"),
          errors: unknown[] = [],
          ready = Deferred.makeUnsafe<void>(),
          realm = Realm.make({
            onError: (error) => {
              errors.push(error);
            },
          }),
          runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "unbounded" });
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
                  yield* Frond.Journal.stage(
                    (stage) =>
                      Effect.gen(function* () {
                        yield* Frond.Journal.update(stage, (read, write) => {
                          if (read(ctx.result) > 0) throw full;
                          write(ctx.result, 1);
                        });
                        yield* Deferred.succeed(ready, undefined);
                        return yield* Effect.never;
                      }),
                    { optimistic: true }
                  );
                },
                { admission: "queue", timeout: "1 second" }
              ),
            },
          }
        ) {}
        const desk = runtime.handle(Desk),
          box = (yield* desk.read).result,
          call = yield* Effect.forkChild(Effect.flip(desk.operations.save()));
        yield* Deferred.await(ready);
        Realm.update(realm, (_, write) => write(box, 2));
        yield* TestClock.adjust("1 second");
        const answer = yield* Fiber.join(call);
        yield* runtime.stop;
        expect(errors).toEqual([full]);
        expect(answer).toEqual({ _tag: "Defect", defect: full });
      }),
      TestClock.layer()
    )
  ));
test("late word on a static node", async () => {
  const run = Effect.runPromise,
    runtime = await run(Testing.start()),
    gate = Deferred.makeUnsafe<void>();
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(0);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* () {
            const fiber = yield* Frond.Journal.stage(() =>
              Effect.forkScoped(Effect.andThen(Deferred.await(gate), Frond.Journal.invalidate))
            );
            yield* Deferred.succeed(gate, undefined);
            return (yield* Fiber.await(fiber))._tag;
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const answer = await run(runtime.handle(Desk).operations.save()),
    stopped = await Effect.runPromiseExit(runtime.stop);
  expect([answer, stopped._tag]).toEqual(["Failure", "Failure"]);
});
