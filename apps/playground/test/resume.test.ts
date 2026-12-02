// What keeps a room's messages whole across a dropped feed and a refresh: the feed resumes after
// the last message held, and a refresh merges the server's history with what is held.
import { expect, test } from "bun:test";
import { Realm, Source } from "@frondruntime/sorus";
import { Effect, Stream } from "effect";
import { Backend } from "../server/backend";
import { Room } from "../src/app/room";
import { startApp } from "./harness";

test("following after a message replays only the messages after it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const backend = yield* Backend;
      const first = yield* backend.post("ada", "design", "one", null);
      yield* backend.post("ada", "design", "two", null);
      yield* backend.post("ada", "design", "three", null);
      const replayed = yield* backend
        .follow("design", first.messageId)
        .pipe(Stream.take(2), Stream.runCollect);
      expect(
        Array.from(replayed).map((event) => (event._tag === "Posted" ? event.message.text : "-"))
      ).toEqual(["two", "three"]);
    }).pipe(Effect.provide(Backend.layer({ latencyMs: 0, failureRate: 0 })))
  ));

test("a refresh keeps a message held here that the server's history does not list", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { runtime, realm } = yield* startApp({ name: "ada" });
        const handle = runtime.handle(Room, { roomId: "design" });
        const room = yield* handle.read;
        yield* handle.operations.post({ text: "kept", replyTo: null });
        const pushed = {
          messageId: "pushed-only",
          roomId: "design",
          author: "bob",
          text: "pushed",
          replyTo: null,
          sentAt: 0,
        };
        Realm.update(realm, (read, write) =>
          write(room.result.$messages, [...read(room.result.$messages), pushed])
        );

        yield* handle.refresh();
        expect(Source.peek(room.result.$messages).map((message) => message.text)).toEqual([
          "kept",
          "pushed",
        ]);
      })
    )
  ));
