// Backs the `host` region of host.ts, printed by docs/public/failures/lifetime.md.
import { expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus";
import { Effect, Exit } from "effect";
import { OpenSocket } from "./cleanup";
import { type App, boot, reload, shutdown, start } from "./host";
import { memoryNames, Names } from "./session";

const withSocket =
  (lifetime: string[], fail = false) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(OpenSocket, (token) => {
        if (fail) throw new Error("the socket refused");
        lifetime.push(`opened with ${token}`);
        return { rooms: () => [], close: () => void lifetime.push("closed") };
      }),
      Effect.provideService(Names, memoryNames("ada"))
    );

test("a start whose first read fails disposes its realm", async () => {
  const realm = Realm.make();
  const exit = await Effect.runPromiseExit(start(realm).pipe(withSocket([], true)));
  expect(Exit.isFailure(exit)).toBe(true);
  expect(Realm.status(realm)).toBe("disposed");
});

test("a reload hands over the next app before the old one closes", async () => {
  const lifetime: string[] = [];
  const first = await Effect.runPromise(boot.pipe(withSocket(lifetime)));
  const rendered: App[] = [];
  const next = await Effect.runPromise(
    reload(first, async (app) => {
      await Promise.resolve();
      rendered.push(app);
      lifetime.push("rendered");
    }).pipe(withSocket(lifetime))
  );
  expect(rendered).toEqual([next]);
  expect(lifetime).toEqual([
    "opened with token-ada",
    "opened with token-ada",
    "rendered",
    "closed",
  ]);
  expect(Realm.status(first.realm)).toBe("disposed");
  expect(Realm.status(next.realm)).toBe("open");
  await Effect.runPromise(shutdown(next));
  expect(Realm.status(next.realm)).toBe("disposed");
});

test("a reload whose handoff fails shuts the next app down and keeps the old one", async () => {
  const lifetime: string[] = [];
  const first = await Effect.runPromise(boot.pipe(withSocket(lifetime)));
  let next: App | undefined;
  const exit = await Effect.runPromiseExit(
    reload(first, async (app) => {
      next = app;
      throw new Error("the tree refused");
    }).pipe(withSocket(lifetime))
  );
  expect(Exit.isFailure(exit)).toBe(true);
  expect(next && Realm.status(next.realm)).toBe("disposed");
  expect(Realm.status(first.realm)).toBe("open");
  expect(lifetime).toEqual(["opened with token-ada", "opened with token-ada", "closed"]);
  await Effect.runPromise(shutdown(first));
});
