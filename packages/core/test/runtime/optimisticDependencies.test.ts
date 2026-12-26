import { expect, test } from "bun:test";
import { Box, Source } from "@frondruntime/sorus-effect";
import { Deferred, Effect } from "effect";
import { Frond } from "../../src/index";
import { host, open, release, run } from "./runtimeTestFixtures";

// The shelf stays unconfirmed until the receipt settles. Each node runs
// one call. Only two visible stages can share the shelf's pending count.
for (const { name, showAdd, showCopy, guarded, shown, rejected } of [
  {
    name: "an optimistic copy shows the pending count and lands the confirmed count",
    showAdd: true,
    showCopy: true,
    guarded: false,
    shown: 2,
    rejected: false,
  },
  {
    name: "an optimistic guard can reject the pending count before rollback",
    showAdd: true,
    showCopy: true,
    guarded: true,
    shown: 0,
    rejected: true,
  },
  {
    name: "a hidden copy checks the confirmed count while the shelf shows a pending add",
    showAdd: true,
    showCopy: false,
    guarded: true,
    shown: 0,
    rejected: false,
  },
  {
    name: "an optimistic copy checks the confirmed count while the shelf hides its add",
    showAdd: false,
    showCopy: true,
    guarded: true,
    shown: 1,
    rejected: false,
  },
]) {
  test(name, async () => {
    const { runtime, failures } = host();
    const adding = open();
    const copying = open();
    const staged = open();
    const attempted = open();
    const full = new Error("No room");
    class Shelf extends Frond.Node(
      { name: "Shelf", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, 1));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          add: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Frond.Journal.update(stage, (read, write) =>
                      write(ctx.result, read(ctx.result) + 1)
                    );
                    release(staged);
                    yield* Deferred.await(adding);
                    return yield* Effect.fail("offline");
                  }),
                { optimistic: showAdd }
              );
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    class Receipt extends Frond.Node(
      {
        name: "Receipt",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<Box<number>>(),
        dependencies: Frond.Dependencies(() => ({ shelf: Frond.Dependency.on(Shelf) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, 0));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          copy: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage(
                (stage) =>
                  Effect.gen(function* () {
                    yield* Effect.ensuring(
                      Frond.Journal.update(stage, (read, write) => {
                        const count = read(ctx.dependencies.shelf.result);
                        if (guarded && count > 1) throw full;
                        write(ctx.result, count);
                      }),
                      Effect.sync(() => release(attempted))
                    );
                    yield* Deferred.await(copying);
                  }),
                { optimistic: showCopy }
              );
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    try {
      const receipt = runtime.handle(Receipt);
      const shelf = runtime.handle(Shelf);
      const target = (await run(receipt.read)).result;
      const source = (await run(shelf.read)).result;
      const add = Frond.runEffect(shelf.operations.add());
      await run(Deferred.await(staged));
      expect(Source.peek(source)).toBe(showAdd ? 2 : 1);
      const copy = Frond.runEffect(receipt.operations.copy());
      await run(Deferred.await(attempted));
      expect(Source.peek(target)).toBe(shown);
      release(copying);
      const result = await copy;
      if (rejected) {
        expect(result._tag).toBe("Defect");
        if (result._tag === "Defect") expect(result.defect).toBe(full);
      } else {
        expect(result).toEqual({ _tag: "Success", value: undefined });
      }
      expect(Source.peek(source)).toBe(showAdd ? 2 : 1);
      expect(Source.peek(target)).toBe(rejected ? 0 : 1);
      release(adding);
      expect(await add).toEqual({ _tag: "Failure", error: "offline" });
      expect(Source.peek(source)).toBe(1);
      expect(failures).toEqual([]);
      expect(Source.peek(target)).toBe(rejected ? 0 : 1);
    } finally {
      release(copying);
      release(adding);
      await run(runtime.stop);
    }
  });
}
