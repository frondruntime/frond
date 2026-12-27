import { expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect } from "effect";
import { Frond } from "../../src/index";
import { host, run } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

test("a stage that lands moves the revision before its call settles", async () => {
  const { realm, runtime } = host();
  const gate = Effect.runSync(Deferred.make<void>());
  const landed = Effect.runSync(Deferred.make<void>());
  class Doc extends Frond.Node(
    {
      name: "Doc",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ text: Box<string> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ text: Box.make(ctx.realm, "") });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (_read, write) => write(ctx.result.text, "a"))
            );
            yield* Deferred.succeed(landed, undefined);
            yield* Deferred.await(gate);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  const doc = runtime.handle(Doc);
  await run(doc.read);
  expect(peek(realm, doc.revision)).toBe(1);
  const saving = run(doc.operations.save());
  await Effect.runPromise(Deferred.await(landed));
  expect(peek(realm, doc.revision)).toBe(2);
  Effect.runSync(Deferred.succeed(gate, undefined));
  await saving;
  expect(peek(realm, doc.revision)).toBe(2);
  await run(runtime.stop);
});
