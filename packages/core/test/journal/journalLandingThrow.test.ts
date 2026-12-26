import { expect, test } from "bun:test";
import { Box, Collection, isSorusError, Realm, Source } from "@frondruntime/sorus-effect";
import { Cause, Effect } from "effect";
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
