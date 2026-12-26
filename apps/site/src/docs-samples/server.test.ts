/// <reference types="bun" />
// Backs the samples in docs/public/work/server-data.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { type Box, type Computed, Realm } from "@frondruntime/sorus";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { type Task, TaskServer, Tasks, Unreachable } from "./server";

// A task server in memory. `complete` writes, then answers as `mode` says.
const server = (mode: "answers" | "fails" | "hangs" = "answers") => {
  let rows: ReadonlyArray<Task> = [
    { id: "a", title: "Water the plants", done: false },
    { id: "b", title: "Pay rent", done: false },
  ];
  return {
    list: () => Effect.sync(() => rows),
    complete: (id: string) =>
      Effect.andThen(
        Effect.sync(() => {
          rows = rows.map((task) => (task.id === id ? { ...task, done: true } : task));
        }),
        mode === "answers"
          ? Effect.void
          : mode === "fails"
            ? Effect.fail(new Unreachable())
            : Effect.never
      ),
  };
};

const peek = <A>(runtime: TestRuntime, box: Box<A> | Computed<A>): A =>
  Realm.untracked(runtime.realm, (read) => read(box));

const startWith = (taskServer: TaskServer) =>
  Effect.runPromise(Testing.start().pipe(Effect.provideService(TaskServer, taskServer)));

test("the list loads once, and the open count is derived from it", async () => {
  await using runtime = await startWith(server());
  const { result } = await Effect.runPromise(runtime.handle(Tasks).read);

  expect(peek(runtime, result.$rows).map((task) => task.id)).toEqual(["a", "b"]);
  expect(peek(runtime, result.$open)).toBe(2);
});

test("a completed task shows at the next read of the list", async () => {
  await using runtime = await startWith(server());
  const tasks = runtime.handle(Tasks);
  const { result } = await Effect.runPromise(tasks.read);

  await Effect.runPromise(runtime.handle(Tasks).operations.complete("a"));
  expect(peek(runtime, tasks.validity.state)._tag).toBe("Stale");
  await Effect.runPromise(tasks.read);
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, result.$open)).toBe(1);
  expect(peek(runtime, tasks.validity.state)._tag).toBe("Current");
});

test("a request that failed after writing still marks the list stale", async () => {
  await using runtime = await startWith(server("fails"));
  const tasks = runtime.handle(Tasks);
  const { result } = await Effect.runPromise(tasks.read);

  const outcome = await Frond.runEffect(runtime.handle(Tasks).operations.complete("a"));
  expect(outcome._tag).toBe("Failure");
  expect(peek(runtime, tasks.validity.state)._tag).toBe("Stale");
  await Effect.runPromise(tasks.read);
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, result.$open)).toBe(1);
});

test("a request that never answers marks the list stale when the call times out", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const tasks = runtime.handle(Tasks);
      yield* tasks.read;
      const completing = Frond.runEffect(runtime.handle(Tasks).operations.complete("a"));
      // Lets the call start before the clock moves.
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)));
      yield* TestClock.adjust("10 seconds");

      const outcome = yield* Effect.promise(() => completing);
      expect(outcome).toMatchObject({ _tag: "Failure", error: { _tag: "TimedOut" } });
      expect(peek(runtime, tasks.validity.state)._tag).toBe("Stale");
      yield* runtime.stop;
    }).pipe(Effect.provideService(TaskServer, server("hangs")), Effect.provide(TestClock.layer()))
  );
});

test("a caller that leaves still leaves the list stale", async () => {
  await using runtime = await startWith(server("hangs"));
  const tasks = runtime.handle(Tasks);
  await Effect.runPromise(tasks.read);

  const fiber = Effect.runFork(runtime.handle(Tasks).operations.complete("a"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await Effect.runPromise(Fiber.interrupt(fiber));
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, tasks.validity.state)._tag).toBe("Stale");
});

test("a request that dies still leaves the list stale", async () => {
  await using runtime = await startWith({
    ...server(),
    complete: () => Effect.die(new Error("the client broke")),
  });
  const tasks = runtime.handle(Tasks);
  await Effect.runPromise(tasks.read);

  const outcome = await Frond.runEffect(tasks.operations.complete("a"));
  expect(outcome._tag).toBe("Defect");
  expect(peek(runtime, tasks.validity.state)._tag).toBe("Stale");
});
