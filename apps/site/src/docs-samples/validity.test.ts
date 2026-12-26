// Printed by docs/public/work/validity.md.

import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { OpenSocket } from "./cleanup";
import { memoryNames, Names } from "./session";
import { Room } from "./start";
import { Directory } from "./validity";
import { pull, showAgain } from "./validity.screen";

// #region staleRead
test("a stale read answers the held list, and the refresh lands the new one", async () => {
  const rooms = ["general"];
  const open = () => ({ rooms: () => rooms, close: () => {} });
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(OpenSocket, open),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
  const directory = runtime.handle(Directory);
  const held = await Effect.runPromise(directory.read);

  await Effect.runPromise(runtime.handle(Room, { roomId: "garden" }).operations.join());
  rooms.push("garden");
  await Effect.runPromise(directory.validity.invalidate);
  const stale = Realm.untracked(runtime.realm, (read) => read(directory.validity.state));
  expect(stale._tag).toBe("Stale");

  expect(await Effect.runPromise(directory.read)).toBe(held);
  await Effect.runPromise(Testing.settle(runtime));

  const seen = Realm.untracked(runtime.realm, (read) => [
    read(held.result.$rooms),
    read(directory.validity.state),
  ]);
  expect(seen).toEqual([["general", "garden"], { _tag: "Current" }]);
});
// #endregion

test("a confirm marks the held value current when its call succeeds", async () => {
  class Counter extends Frond.Node(
    {
      name: "Counter",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ count: number }>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ count: 0 });
        },
        { timeout: "5 seconds" }
      ),
      refresh: Frond.Refresh(function* () {}, { timeout: "5 seconds" }),
      operations: {
        confirm: Frond.Operation(
          function* (_context, succeed: boolean) {
            return yield* Frond.Journal.stage(() =>
              Effect.gen(function* () {
                yield* Frond.Journal.confirm;
                if (!succeed) {
                  return yield* Effect.fail("rejected" as const);
                }
              })
            );
          },
          { admission: "queue", timeout: "5 seconds" }
        ),
      },
    }
  ) {}

  await using runtime = await Effect.runPromise(Testing.start());
  const counter = runtime.handle(Counter);
  const state = () => Realm.untracked(runtime.realm, (read) => read(counter.validity.state))._tag;
  await Effect.runPromise(counter.read);
  await Effect.runPromise(counter.validity.invalidate);
  expect(state()).toBe("Stale");

  await Effect.runPromise(Effect.ignore(counter.operations.confirm(false)));
  expect(state()).toBe("Stale");
  await Effect.runPromise(counter.operations.confirm(true));
  expect(state()).toBe("Current");
});

test("a list shown again fetches once more, and a pull answers after its rooms land", async () => {
  const rooms = ["general"];
  const open = () => ({ rooms: () => [...rooms], close: () => {} });
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(OpenSocket, open),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
  const directory = runtime.handle(Directory);
  const { result } = await Effect.runPromise(directory.read);
  const seen = () => Realm.untracked(runtime.realm, (read) => read(result.$rooms));

  rooms.push("garden");
  await Effect.runPromise(showAgain(runtime));
  expect(seen()).toEqual(["general"]);
  await Effect.runPromise(Testing.settle(runtime));
  expect(seen()).toEqual(["general", "garden"]);

  rooms.push("attic");
  await Effect.runPromise(pull(runtime));
  expect(seen()).toEqual(["general", "garden", "attic"]);
});
