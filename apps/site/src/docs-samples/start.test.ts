// Tests the samples docs/public/start/index.md prints.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Chat, Room, runChat } from "./start";

const key = { roomId: "general" };

test("join writes both boxes in one update", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const room = runtime.handle(Room, key);
  const { result: value } = await Effect.runPromise(room.read);
  expect(value.title).toBe("Room general");
  await Effect.runPromise(room.operations.join());
  const seen = Realm.untracked(runtime.realm, (read) => [
    read(value.$joined),
    read(value.$viewers),
  ]);
  expect(seen).toEqual([true, 1]);
});

test("send appends to the room's messages and answers the text", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const chat = runtime.handle(Chat, key);
  const { $messages } = (await Effect.runPromise(chat.read)).result;
  expect(await Effect.runPromise(chat.operations.send("hello"))).toBe("hello");
  expect(Realm.untracked(runtime.realm, (read) => read($messages))).toEqual(["hello"]);
});

test("runChat starts a runtime, reads, calls, and stops it", async () => {
  const realm = Realm.make({
    onError: (error) => {
      throw error;
    },
  });
  expect(await Effect.runPromise(runChat(realm))).toEqual({ title: "Room general", sent: "hello" });
});

test("a read after the runtime stopped answers Interrupted with reason Stopped", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  const room = runtime.handle(Room, key);
  await Effect.runPromise(runtime.stop);
  expect(await Frond.runEffect(room.read)).toEqual({
    _tag: "Interrupted",
    reason: "Stopped",
  });
});
