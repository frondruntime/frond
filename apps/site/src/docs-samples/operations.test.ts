/// <reference types="bun" />
// Tests the claims of docs/public/work/operations.md; its printed sample is `host`.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Deferred, Effect } from "effect";
import { sendFromHost } from "./operations";
import { Chat, Room } from "./start";

const key = { roomId: "general" };

// A node whose one operation waits on a gate per input, under the admission given.
function gated(admission: Frond.Admission) {
  const gates = new Map<string, Deferred.Deferred<void>>();
  const log: Array<string> = [];
  const gate = (name: string) => {
    let found = gates.get(name);
    if (found === undefined) {
      found = Deferred.makeUnsafe<void>();
      gates.set(name, found);
    }
    return found;
  };
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<void>(),
    },
    {
      acquire: Frond.Acquire(function* () {}, { timeout: "unbounded" }),
      operations: {
        step: Frond.Operation(
          function* (_context, name: string) {
            log.push(`start ${name}`);
            yield* Deferred.await(gate(name));
            log.push(`end ${name}`);
            return name;
          },
          { admission, timeout: "unbounded" }
        ),
        other: Frond.Operation(
          function* () {
            yield* Effect.sync(() => log.push("other"));
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const open = (name: string) => Effect.runSync(Deferred.succeed(gate(name), undefined));
  return { Desk, log, open };
}

const turns = Effect.gen(function* () {
  for (let index = 0; index < 20; index += 1) {
    yield* Effect.yieldNow;
  }
});

function fork<A, E>(effect: Effect.Effect<A, E>) {
  return Frond.runEffect(effect as Effect.Effect<A, Frond.ReadError<never>>);
}

test("join writes both boxes of Room in one update, before the caller is answered", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const room = runtime.handle(Room, key);
  const { result } = await Effect.runPromise(room.read);
  const seen: Array<string> = [];
  Realm.watch(
    runtime.realm,
    (read) => `${read(result.$joined)} ${read(result.$viewers)}`,
    (both) => {
      seen.push(both);
    }
  );
  await Effect.runPromise(room.operations.join());
  expect(seen).toEqual(["true 1"]);
});

test("a call that fails lands none of its staged writes", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  class Tally extends Frond.Node(
    {
      name: "Tally",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ $count: Box<number> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        add: Frond.Operation(
          function* (context) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (_read, write) => {
                  write(context.result.$count, 1);
                });
                return yield* Effect.fail("refused" as const);
              })
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const tally = runtime.handle(Tally);
  const { $count } = (await Effect.runPromise(tally.read)).result;
  expect(await Frond.runEffect(tally.operations.add())).toEqual({
    _tag: "Failure",
    error: "refused",
  });
  expect(Realm.untracked(runtime.realm, (read) => read($count))).toBe(0);
});

test("a write through Realm.update shows at once and stays after a failed call", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const gate = Deferred.makeUnsafe<void>();
  class Tally extends Frond.Node(
    {
      name: "Tally",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ $count: Box<number> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        add: Frond.Operation(
          function* (context) {
            Realm.update(context.realm, (read, write) => {
              write(context.result.$count, read(context.result.$count) + 1);
            });
            yield* Deferred.await(gate);
            return yield* Effect.fail("refused" as const);
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const tally = runtime.handle(Tally);
  const { $count } = (await Effect.runPromise(tally.read)).result;
  const adding = Frond.runEffect(tally.operations.add());
  await Effect.runPromise(turns);
  expect(Realm.untracked(runtime.realm, (read) => read($count))).toBe(1);
  Effect.runSync(Deferred.succeed(gate, undefined));
  expect((await adding)._tag).toBe("Failure");
  expect(Realm.untracked(runtime.realm, (read) => read($count))).toBe(1);
});

test("queue runs calls one after another", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const { Desk, log, open } = gated("queue");
  const desk = runtime.handle(Desk);
  const first = fork(desk.operations.step("a"));
  const second = fork(desk.operations.step("b"));
  await Effect.runPromise(turns);
  expect(log).toEqual(["start a"]);
  open("a");
  open("b");
  await first;
  await second;
  expect(log).toEqual(["start a", "end a", "start b", "end b"]);
});

test("reject refuses a call while one runs, and a call of another operation queues", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const { Desk, log, open } = gated("reject");
  const desk = runtime.handle(Desk);
  const first = fork(desk.operations.step("a"));
  await Effect.runPromise(turns);
  expect(await fork(desk.operations.step("b"))).toEqual({
    _tag: "Interrupted",
    reason: "Rejected",
  });
  const other = fork(desk.operations.other());
  await Effect.runPromise(turns);
  expect(log).toEqual(["start a"]);
  open("a");
  await first;
  await other;
  expect(log).toEqual(["start a", "end a", "other"]);
});

test("join shares one run between same-input calls and queues another input", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const { Desk, log, open } = gated("join");
  const desk = runtime.handle(Desk);
  const first = fork(desk.operations.step("a"));
  const same = fork(desk.operations.step("a"));
  const different = fork(desk.operations.step("b"));
  await Effect.runPromise(turns);
  expect(log).toEqual(["start a"]);
  open("a");
  open("b");
  expect(await first).toEqual({ _tag: "Success", value: "a" });
  expect(await same).toEqual({ _tag: "Success", value: "a" });
  expect(await different).toEqual({ _tag: "Success", value: "b" });
  expect(log).toEqual(["start a", "end a", "start b", "end b"]);
});

test("latest joins a same-input call and supersedes one with another input", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const { Desk, open } = gated("latest");
  const desk = runtime.handle(Desk);
  const first = fork(desk.operations.step("a"));
  await Effect.runPromise(turns);
  const same = fork(desk.operations.step("a"));
  const second = fork(desk.operations.step("b"));
  await Effect.runPromise(turns);
  open("b");
  expect(await first).toEqual({ _tag: "Interrupted", reason: "Superseded" });
  expect(await same).toEqual({ _tag: "Interrupted", reason: "Superseded" });
  expect(await second).toEqual({ _tag: "Success", value: "b" });
});

test("an input that is not plain data matches by identity", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const gate = Deferred.makeUnsafe<void>();
  let runs = 0;
  class Upload extends Frond.Node(
    {
      name: "Upload",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<void>(),
    },
    {
      acquire: Frond.Acquire(function* () {}, { timeout: "unbounded" }),
      operations: {
        send: Frond.Operation(
          function* (_context, _file: Blob) {
            runs += 1;
            yield* Deferred.await(gate);
          },
          { admission: "join", timeout: "unbounded" }
        ),
      },
    }
  ) {}
  const upload = runtime.handle(Upload);
  const file = new Blob(["x"]);
  const calls = [
    fork(upload.operations.send(file)),
    fork(upload.operations.send(file)),
    fork(upload.operations.send(new Blob(["x"]))),
  ];
  await Effect.runPromise(turns);
  expect(runs).toBe(1);
  Effect.runSync(Deferred.succeed(gate, undefined));
  await Promise.all(calls);
  expect(runs).toBe(2);
});

test("busy is true while a call runs", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const { Desk, open } = gated("queue");
  const desk = runtime.handle(Desk);
  await Effect.runPromise(desk.read);
  const read = () => Realm.untracked(runtime.realm, (get) => get(desk.busy));
  expect(read()).toBe(false);
  const call = fork(desk.operations.step("a"));
  await Effect.runPromise(turns);
  expect(read()).toBe(true);
  open("a");
  await call;
  expect(read()).toBe(false);
});

test("an aborted signal answers Interrupted with reason Aborted", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const controller = new AbortController();
  const chat = runtime.handle(Chat, key);
  await Effect.runPromise(chat.read);
  controller.abort();
  expect(await sendFromHost(runtime, "hello", controller.signal)).toEqual({
    _tag: "Interrupted",
    reason: "Aborted",
  });
});

test("sendFromHost answers Success with the sent text", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const outcome = await sendFromHost(runtime, "hello", new AbortController().signal);
  expect(outcome).toEqual({ _tag: "Success", value: "hello" });
});
