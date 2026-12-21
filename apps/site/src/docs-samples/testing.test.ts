// Printed in docs/public/tools/testing.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Session } from "./session";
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
class SignedIn extends Frond.Node(
  {
    name: "SignedIn",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ token: Frond.Sensitive.seal("token-test") });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

test("a replacement runs under the original's name", async () => {
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.replace(Session, SignedIn)] })
  );
  const ended = Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "AcquireEnded" && event.node === "Session")
  );

  const { result } = await Effect.runPromise(runtime.handle(Session).read);
  expect(Frond.Sensitive.unseal(result.token)).toBe("token-test");
  expect(await ended).toMatchObject({ _tag: "AcquireEnded", end: "Success" });
});
// #endregion
