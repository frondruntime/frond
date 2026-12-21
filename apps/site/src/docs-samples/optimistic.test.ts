/// <reference types="bun" />
// Tests the claims of docs/public/work/optimistic.md; its printed sample is `likes`.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Deferred, Effect } from "effect";
import { LikeRefused, Likes, SendLike } from "./optimistic";

// Lets queued work run: a call's body starts after a few turns of the event loop.
const turns = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)));

// A server whose answer waits on `gate`, then counts `count` or refuses.
const serverOf = (gate: Deferred.Deferred<number | "refuse">) => () =>
  Effect.flatMap(Deferred.await(gate), (answer) =>
    answer === "refuse" ? Effect.fail(new LikeRefused()) : Effect.succeed(answer)
  );

const startWith = (gate: Deferred.Deferred<number | "refuse">) =>
  Effect.runPromise(Testing.start().pipe(Effect.provideService(SendLike, serverOf(gate))));

test("the guess shows while the request runs, and the server's count lands", async () => {
  const gate = Deferred.makeUnsafe<number | "refuse">();
  await using runtime = await startWith(gate);
  const likes = runtime.handle(Likes, { messageId: "m1" });
  const { $count } = (await Effect.runPromise(likes.read)).result;
  const count = () => Realm.untracked(runtime.realm, (read) => read($count));

  const liking = Frond.runEffect(likes.operations.like());
  await Effect.runPromise(turns);
  expect(count()).toBe(1);

  Effect.runSync(Deferred.succeed(gate, 7));
  expect((await liking)._tag).toBe("Success");
  expect(count()).toBe(7);
});

test("a refused like takes the guess back", async () => {
  const gate = Deferred.makeUnsafe<number | "refuse">();
  await using runtime = await startWith(gate);
  const likes = runtime.handle(Likes, { messageId: "m1" });
  const { $count } = (await Effect.runPromise(likes.read)).result;
  const count = () => Realm.untracked(runtime.realm, (read) => read($count));

  const liking = Frond.runEffect(likes.operations.like());
  await Effect.runPromise(turns);
  expect(count()).toBe(1);

  Effect.runSync(Deferred.succeed(gate, "refuse"));
  expect(await liking).toMatchObject({ _tag: "Failure", error: { _tag: "LikeRefused" } });
  expect(count()).toBe(0);
});

test("a call waiting for the lane shows nothing until its body runs", async () => {
  const gate = Deferred.makeUnsafe<number | "refuse">();
  await using runtime = await startWith(gate);
  const likes = runtime.handle(Likes, { messageId: "m1" });
  const { $count } = (await Effect.runPromise(likes.read)).result;
  const count = () => Realm.untracked(runtime.realm, (read) => read($count));

  const first = Frond.runEffect(likes.operations.like());
  const second = Frond.runEffect(likes.operations.like());
  await Effect.runPromise(turns);
  expect(count()).toBe(1);

  Effect.runSync(Deferred.succeed(gate, 1));
  expect((await first)._tag).toBe("Success");
  expect((await second)._tag).toBe("Success");
});

test("a like whose last caller leaves takes the guess back", async () => {
  const gate = Deferred.makeUnsafe<number | "refuse">();
  await using runtime = await startWith(gate);
  const likes = runtime.handle(Likes, { messageId: "m1" });
  const { $count } = (await Effect.runPromise(likes.read)).result;
  const count = () => Realm.untracked(runtime.realm, (read) => read($count));

  const screen = new AbortController();
  const liking = Frond.runEffect(likes.operations.like(), { signal: screen.signal });
  await Effect.runPromise(turns);
  expect(count()).toBe(1);

  screen.abort();
  expect(await liking).toMatchObject({ _tag: "Interrupted", reason: "Aborted" });
  await Effect.runPromise(Testing.settle(runtime));
  expect(count()).toBe(0);
});
