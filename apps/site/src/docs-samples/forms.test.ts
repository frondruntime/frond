/// <reference types="bun" />
// Backs docs/public/react/forms.md; its printed regions are `lobby`, `unwrap`, `form`, and `draft`.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Cause, Deferred, Effect, Fiber } from "effect";
import { createRoom, Lobby, NewRoom, RoomDraft, submitDraft, unwrapped } from "./forms";

const outcomeOf = (realm: Realm, form: NewRoom) =>
  Realm.untracked(realm, (read) => read(form.$submitOutcome));

test("a taken title ends the submit Rejected, with the issue on the title field", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const lobby = runtime.handle(Lobby);
  const form = NewRoom.make(runtime.realm);
  form.fields.title.change("general");

  const exit = await Effect.runPromiseExit(form.submit(createRoom(lobby.operations, form)));

  expect(exit._tag).toBe("Failure");
  expect(outcomeOf(runtime.realm, form)).toEqual({ _tag: "Rejected" });
  expect(Realm.untracked(runtime.realm, (read) => read(form.fields.title.$issues))).toEqual([
    { code: "taken", params: {}, path: [] },
  ]);
  const { result } = await Effect.runPromise(lobby.read);
  expect(Realm.untracked(runtime.realm, (read) => read(result.$titles))).toEqual(["general"]);
});

test("a new title ends the submit Success with the call's answer", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const lobby = runtime.handle(Lobby);
  const form = NewRoom.make(runtime.realm);
  form.fields.title.change("random");

  await Effect.runPromise(form.submit(createRoom(lobby.operations, form)));

  expect(outcomeOf(runtime.realm, form)).toEqual({ _tag: "Success", value: "random" });
});

test("a call passed to submit as it is records every ending as Failure", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const lobby = runtime.handle(Lobby);
  const form = NewRoom.make(runtime.realm);
  form.fields.title.change("general");
  await Effect.runPromiseExit(form.submit(({ title }) => lobby.operations.create(title)));
  expect(outcomeOf(runtime.realm, form)).toMatchObject({
    _tag: "Failure",
    error: { _tag: "Failed", failure: { _tag: "TitleTaken" } },
  });

  class Broken extends Frond.Node(
    { name: "Broken", key: Frond.Key.singleton(), result: Frond.Result.type<void>() },
    {
      acquire: Frond.Acquire(function* () {}, { timeout: "unbounded" }),
      operations: {
        create: Frond.Operation(
          function* (_context, _title: string) {
            return yield* Effect.die(new Error("bug"));
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const broken = runtime.handle(Broken);
  await Effect.runPromiseExit(form.submit(({ title }) => broken.operations.create(title)));
  expect(outcomeOf(runtime.realm, form)).toMatchObject({
    _tag: "Failure",
    error: { _tag: "Defect" },
  });

  await Effect.runPromiseExit(
    form.submit(({ title }) => unwrapped(broken.operations.create(title)))
  );
  expect(outcomeOf(runtime.realm, form)).toMatchObject({ _tag: "Defect" });
});

test("an interrupted call ends the submit Interrupted", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const lobby = runtime.handle(Lobby);
  await Effect.runPromise(lobby.read);
  const form = NewRoom.make(runtime.realm);
  form.fields.title.change("random");
  await Effect.runPromise(runtime.stop);

  await Effect.runPromiseExit(form.submit(createRoom(lobby.operations, form)));

  expect(outcomeOf(runtime.realm, form)).toEqual({ _tag: "Interrupted" });
});

test("an untouched empty form reads invalid with no error shown until a submit", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const form = NewRoom.make(runtime.realm);
  const shown = () => Realm.untracked(runtime.realm, (read) => read(form.fields.title.$error));
  expect(Realm.untracked(runtime.realm, (read) => read(form.$isValid))).toBe(false);
  expect(shown()).toBeUndefined();

  await Effect.runPromiseExit(form.submit(createRoom(runtime.handle(Lobby).operations, form)));

  expect(shown()).toMatchObject({ code: "required" });
});

test("a draft held by a node keeps its text across reads, and empties when its room is made", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const first = await Effect.runPromise(runtime.handle(RoomDraft).read);
  first.result.fields.title.change("general");

  await Effect.runPromise(submitDraft(runtime));
  const again = await Effect.runPromise(runtime.handle(RoomDraft).read);
  expect(again.result).toBe(first.result);
  expect(outcomeOf(runtime.realm, again.result)).toEqual({ _tag: "Rejected" });
  // A taken title keeps the text and its issue.
  expect(Realm.untracked(runtime.realm, (read) => read(again.result.fields.title.$value))).toBe(
    "general"
  );
  expect(Realm.untracked(runtime.realm, (read) => read(again.result.fields.title.$issues))).toEqual(
    [{ code: "taken", params: {}, path: [] }]
  );

  again.result.fields.title.change("random");
  await Effect.all([submitDraft(runtime), submitDraft(runtime)], { concurrency: 2 }).pipe(
    Effect.runPromise
  );
  const { result } = await Effect.runPromise(runtime.handle(Lobby).read);
  expect(Realm.untracked(runtime.realm, (read) => read(result.$titles))).toEqual([
    "general",
    "random",
  ]);
  expect(Realm.untracked(runtime.realm, (read) => read(again.result.fields.title.$value))).toBe("");
});

test("evicting the draft interrupts a submit running on it and disposes its form", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const draft = runtime.handle(RoomDraft);
  const { result: form } = await Effect.runPromise(draft.read);
  form.fields.title.change("random");
  const started = await Effect.runPromise(Deferred.make<void>());
  const submit = Effect.runFork(
    form.submit(() => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)))
  );
  await Effect.runPromise(Deferred.await(started));

  await Effect.runPromise(draft.evict);
  const exit = await Effect.runPromise(Fiber.await(submit));
  expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);

  const later = await Effect.runPromiseExit(
    form.submit(createRoom(runtime.handle(Lobby).operations, form))
  );
  expect(later._tag === "Failure" && Cause.hasInterruptsOnly(later.cause)).toBe(true);
});
