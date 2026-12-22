// Printed in docs/public/tools/testing.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import type { Socket } from "./cleanup";
import { Directory } from "./dependencies";
import { Room } from "./start";

// #region ready
test("a ready Room keeps its join operation", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({
      replace: [
        Testing.ready(Room, ({ key, realm }) => ({
          title: `Test ${key.roomId}`,
          $joined: Box.make(realm, false),
          $viewers: Box.make(realm, 0),
        })),
      ],
    })
  );
  const room = runtime.handle(Room, { roomId: "general" });
  const { result } = await Effect.runPromise(room.read);
  await Effect.runPromise(room.operations.join());
  expect(Realm.untracked(runtime.realm, (read) => read(result.$viewers))).toBe(1);
});
// #endregion

// #region replace
class OfflineDirectory extends Frond.Node(
  {
    name: "OfflineDirectory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<string>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $rooms: Box.make<ReadonlyArray<string>>(context.realm, ["general"]),
        });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// No name store and no socket is provided: nothing under `Directory` is made.
test("one fake stands in for Directory and everything under it", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Directory, OfflineDirectory)] })
  );

  const directory = await Effect.runPromise(runtime.handle(Directory).read);
  expect(Realm.untracked(runtime.realm, (read) => read(directory.result.$rooms))).toEqual([
    "general",
  ]);
  await Effect.runPromise(Testing.settle(runtime));
  expect(
    runtime.collected.flatMap((event) => (event._tag === "AcquireStarted" ? [event.node] : []))
  ).toEqual(["Directory"]);
  expect(() => directory.dependencies.transport).toThrow(
    "Directory was replaced by OfflineDirectory"
  );
});
// #endregion

// #region failedRead
class Offline extends Frond.Node(
  { name: "Offline", key: Frond.Key.singleton(), result: Frond.Result.type<Socket>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.fail("offline" as const);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

test("a failed read is a value", async () => {
  await using runtime = await Effect.runPromise(Testing.start({}));

  const error = await Effect.runPromise(Effect.flip(runtime.handle(Offline).read));
  expect(error).toMatchObject({ _tag: "Failed", failure: "offline" });
});
// #endregion
