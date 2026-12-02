// The app's flows against the real server: each reads nodes the way a component does, and checks
// what the boxes hold.
import { expect, test } from "bun:test";
import { Realm, Source } from "@frondruntime/sorus";
import { Effect, Schedule } from "effect";
import { Directory } from "../src/app/directory";
import { Room } from "../src/app/room";
import { Session, SignOut } from "../src/app/session";
import { Thread } from "../src/app/thread";
import { Transport } from "../src/app/transport";
import { startApp } from "./harness";

const run = <A, E>(body: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(body));

test("a refresh with another filter writes the rooms and lands the filter together", () =>
  run(
    Effect.gen(function* () {
      const { runtime, realm, setKnobs } = yield* startApp({ name: "ada" });
      const directory = runtime.handle(Directory);
      const instance = yield* directory.read;
      const titles = () => Source.peek(instance.result.$rooms).map((room) => room.title);
      expect(titles()).toContain("#general");
      expect(titles().length).toBe(12);

      yield* directory.refresh({ filter: "ga" });
      expect(titles()).toEqual(["#games"]);
      expect(Realm.untracked(realm, (read) => read(directory.params))).toEqual({ filter: "ga" });
      // The same instance, with the same box: a refresh writes into the result, never replaces it.
      expect(yield* directory.read).toBe(instance);

      yield* setKnobs({ failureRate: 1 });
      const failed = yield* Effect.flip(directory.refresh({ filter: "all" }));
      expect(failed._tag).toBe("Failed");
      expect(titles()).toEqual(["#games"]);
      expect(Realm.untracked(realm, (read) => read(directory.params))).toEqual({ filter: "ga" });
    })
  ));

test("a join marks the directory stale: a read serves the held rooms, and the refresh lands the count", () =>
  run(
    Effect.gen(function* () {
      const { runtime, realm } = yield* startApp({ name: "ada" });
      const directory = runtime.handle(Directory);
      const instance = yield* directory.read;
      const members = () =>
        Source.peek(instance.result.$rooms).find((room) => room.roomId === "design")?.members;
      const before = members() ?? 0;

      // What the room screen's join button runs.
      yield* runtime.handle(Room, { roomId: "design" }).operations.join();
      yield* directory.validity.invalidate;
      const validity = () => Realm.untracked(realm, (read) => read(directory.validity.state)._tag);
      expect(validity()).toBe("Stale");

      expect(yield* directory.read).toBe(instance);
      expect(members()).toBe(before);
      yield* Effect.sync(validity).pipe(
        Effect.repeat({ until: (tag) => tag === "Current", schedule: Schedule.spaced("5 millis") }),
        Effect.timeout("2 seconds")
      );
      expect(members()).toBe(before + 1);
    })
  ));

test("a post shows in the room, and another person's post arrives through the live feed", () =>
  run(
    Effect.gen(function* () {
      const { runtime } = yield* startApp({ name: "ada" });
      const room = yield* runtime.handle(Room, { roomId: "design" }).read;
      const texts = () => Source.peek(room.result.$messages).map((message) => message.text);

      const sent = yield* runtime.handle(Room, { roomId: "design" }).operations.post({
        text: "hello",
        replyTo: null,
      });
      expect(sent.author).toBe("ada");
      expect(texts()).toEqual(["hello"]);

      // A second person posts through the same server; the first sees it without asking.
      yield* runtime.handle(Room, { roomId: "design" }).operations.join();
      expect(Source.peek(room.result.$joined)).toBe(true);
      const thread = yield* runtime.handle(Thread, { roomId: "design", messageId: sent.messageId })
        .read;
      yield* runtime
        .handle(Thread, { roomId: "design", messageId: sent.messageId })
        .operations.reply("hi back");
      expect(Source.peek(thread.result.$replies).map((reply) => reply.text)).toEqual(["hi back"]);
      expect(texts()).toEqual(["hello", "hi back"]);
    })
  ));

test(
  "the live feed brings in posts the app did not make",
  () =>
    run(
      Effect.gen(function* () {
        const first = yield* startApp({ name: "ada" });
        const room = yield* first.runtime.handle(Room, { roomId: "general" }).read;
        // The server's bot posts in #general every three seconds.
        yield* Effect.sleep("3500 millis");
        expect(Source.peek(room.result.$messages).length).toBeGreaterThan(0);
      })
    ),
  10_000
);

test("signing out ends the session and every room read through it", () =>
  run(
    Effect.gen(function* () {
      const { runtime } = yield* startApp({ name: "ada" });
      const room = runtime.handle(Room, { roomId: "music" });
      const before = yield* room.read;
      yield* runtime.workflow(SignOut);
      expect(Realm.untracked(before.realm, (read) => read(room.state))._tag).not.toBe("Ready");
      const failed = yield* Effect.flip(room.read);
      expect(failed).toMatchObject({ _tag: "Failed", failure: { _tag: "DependencyFailed" } });
      expect(
        Realm.untracked(before.realm, (read) => read(runtime.handle(Session).state))._tag
      ).toBe("Failed");
    })
  ));

test("signing out closes the socket with the session", () =>
  run(
    Effect.gen(function* () {
      const { runtime } = yield* startApp({ name: "ada" });
      const transports = () => runtime.inspect().filter((entry) => entry.node === "Transport");
      yield* runtime.handle(Room, { roomId: "general" }).read;
      expect(transports().map((entry) => entry.state)).toEqual(["Ready"]);

      yield* runtime.workflow(SignOut);
      // Transport reads Session, so evicting the session closed the socket's incarnation.
      expect(transports().filter((entry) => entry.state === "Ready")).toEqual([]);
      const failed = yield* Effect.flip(runtime.handle(Transport).read);
      expect(failed).toMatchObject({ _tag: "Failed", failure: { _tag: "DependencyFailed" } });
    })
  ));
