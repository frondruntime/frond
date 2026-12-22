// Printed in docs/public/tools/testing.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { type Socket, Transport } from "./cleanup";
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
class FakeTransport extends Frond.Node(
  {
    name: "FakeTransport",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<Socket>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const socket: Socket = { rooms: () => ["general"], close: () => {} };
        return yield* Effect.succeed(socket);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

test("a replacement runs under the original's name", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Transport, FakeTransport)] })
  );
  const ended = Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "AcquireEnded" && event.node === "Transport")
  );

  const { result } = await Effect.runPromise(runtime.handle(Transport).read);
  expect(result.rooms()).toEqual(["general"]);
  expect(await ended).toMatchObject({ _tag: "AcquireEnded", end: "Success" });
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
