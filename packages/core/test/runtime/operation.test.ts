import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing, type TestRuntime } from "../../src/testing";
import { readyResult } from "../readyResult";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

/** A counter whose change is a method on the result: it writes its own box, with no operation. */
const counter = (realm: Realm) => {
  const count = Box.make(realm, 0);
  return {
    count,
    add(amount: number): void {
      Realm.update(realm, (read, write) => {
        write(count, read(count) + amount);
      });
    },
  };
};

class Full {
  readonly _tag = "Full";
  constructor(readonly seats: number) {}
}

describe("an operation", () => {
  test("its body reads the acquired result and its input, and the caller gets its output", async () => {
    const { realm, runtime, failures } = host();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number>; add(amount: number): void }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(counter(realm));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* (ctx, guests: number) {
              ctx.result.add(guests);
              return yield* Effect.succeed(`booked ${guests}`);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const before = (await run(desk.read)).result;

    expect(await run(desk.operations.book(3))).toBe("booked 3");
    const after = (await run(desk.read)).result;
    expect(after).toBe(before);
    expect(Realm.untracked(realm, (read) => read(after.count))).toBe(3);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a call on an Idle node acquires first, then runs", async () => {
    const { runtime, failures } = host();
    const order: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ seats: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            order.push("acquire");
            return yield* Effect.succeed({ seats: 4 });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          seats: Frond.Operation(
            function* (ctx) {
              order.push("call");
              return yield* Effect.succeed(ctx.result.seats);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    expect(await run(runtime.handle(Desk).operations.seats())).toBe(4);
    expect(order).toEqual(["acquire", "call"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a call on a failed node answers the acquire's failure, and no body runs", async () => {
    const { runtime, failures } = host();
    let bodies = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("no desk" as const);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* () {
              bodies += 1;
              return yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await errorOf(desk.read)).toEqual({ _tag: "Failed", failure: "no desk" });
    expect(await errorOf(desk.operations.book())).toEqual({ _tag: "Failed", failure: "no desk" });
    expect(bodies).toBe(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a body's failure answers Failed with that failure, and the value stays", async () => {
    const { runtime, failures } = host();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ seats: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ seats: 4 });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* (ctx, guests: number) {
              if (guests > ctx.result.seats) {
                return yield* Effect.fail(new Full(ctx.result.seats));
              }
              return guests;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    expect(await errorOf(desk.operations.book(9))).toEqual({
      _tag: "Failed",
      failure: new Full(4),
    });
    expect(await run(desk.operations.book(2))).toBe(2);
    expect((await run(desk.read)).result).toEqual({ seats: 4 });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a body that interrupts itself answers a Defect with its cause", async () => {
    const { runtime, failures } = host();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          quit: Frond.Operation(
            function* () {
              return yield* Effect.interrupt;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const error = await errorOf(desk.operations.quit());
    expect(error._tag).toBe("Defect");
    const defect = error._tag === "Defect" ? error.defect : undefined;
    expect(Cause.isCause(defect) && Cause.hasInterruptsOnly(defect)).toBe(true);
    expect((await run(desk.read)).result).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("admission", () => {
  /** A node whose `name` operation waits on the gate of its input and logs when it runs. */
  const gated = (admission: Frond.Admission) => {
    const log: Array<string> = [];
    const gates = new Map<string, Deferred.Deferred<void>>();
    const gate = (key: string): Deferred.Deferred<void> => {
      const known = gates.get(key);
      if (known !== undefined) {
        return known;
      }
      const made = open();
      gates.set(key, made);
      return made;
    };
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ seats: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ seats: 4 });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          step: Frond.Operation(
            function* (_ctx, key: string) {
              log.push(`start ${key}`);
              yield* Deferred.await(gate(key));
              log.push(`end ${key}`);
              return key;
            },
            { admission, timeout: "unbounded" }
          ),
        },
      }
    ) {}
    return { Desk, log, gate };
  };

  test("queue runs each call in turn, one at a time", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("queue");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    const second = Effect.runFork(desk.operations.step("b"));
    await run(turns);
    expect(log).toEqual(["start a"]);
    release(gate("a"));
    release(gate("b"));
    expect(await run(Fiber.join(first))).toBe("a");
    expect(await run(Fiber.join(second))).toBe("b");
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reject refuses a call while another runs", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("reject");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    expect(await errorOf(desk.operations.step("b"))).toEqual({
      _tag: "Interrupted",
      reason: "Rejected",
    });
    release(gate("a"));
    expect(await run(Fiber.join(first))).toBe("a");
    expect(log).toEqual(["start a", "end a"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reject queues behind a call of another name, such as a refresh, and runs after it", async () => {
    const { runtime, failures } = host();
    const refreshGate = open();
    class Draft extends Frond.Node(
      {
        name: "Draft",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ saved: number }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ saved: 0 });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Deferred.await(refreshGate);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* () {
              return yield* Effect.succeed("saved");
            },
            { admission: "reject", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const draft = runtime.handle(Draft);
    await run(draft.read);
    const refreshing = Effect.runFork(draft.refresh());
    await run(turns);
    const saving = Effect.runFork(draft.operations.save());
    await run(turns);
    // A second save while the first waits is refused: a call of its name is in flight.
    expect(await errorOf(draft.operations.save())).toEqual({
      _tag: "Interrupted",
      reason: "Rejected",
    });
    release(refreshGate);
    await run(Fiber.join(refreshing));
    expect(await run(Fiber.join(saving))).toBe("saved");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("join runs one body for two callers made with the same input", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("join");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    const second = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    release(gate("a"));
    expect(await run(Fiber.join(first))).toBe("a");
    expect(await run(Fiber.join(second))).toBe("a");
    expect(log).toEqual(["start a", "end a"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("join queues a call made with another input behind, and it runs with its own", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("join");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    const second = Effect.runFork(desk.operations.step("b"));
    await run(turns);
    release(gate("a"));
    expect(await run(Fiber.join(first))).toBe("a");
    release(gate("b"));
    expect(await run(Fiber.join(second))).toBe("b");
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("latest joins a running call made with the same input instead of restarting it", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("latest");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    const second = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    release(gate("a"));
    expect(await run(Fiber.join(first))).toBe("a");
    expect(await run(Fiber.join(second))).toBe("a");
    expect(log).toEqual(["start a", "end a"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("latest supersedes the running call and runs the newest", async () => {
    const { runtime, failures } = host();
    const { Desk, log, gate } = gated("latest");
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.step("a"));
    await run(turns);
    const second = Effect.runFork(desk.operations.step("b"));
    expect(await errorOf(Fiber.join(first))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    release(gate("b"));
    expect(await run(Fiber.join(second))).toBe("b");
    expect(log).toEqual(["start a", "start b", "end b"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a call's lifetime", () => {
  test("an evict interrupts the running body, its caller answers Evicted, and the next call acquires again", async () => {
    const { runtime, failures } = host();
    let acquires = 0;
    let interrupted = 0;
    const gate = open();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            return yield* Effect.succeed(acquires);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          wait: Frond.Operation(
            function* (ctx) {
              yield* Effect.onInterrupt(Deferred.await(gate), () =>
                Effect.sync(() => {
                  interrupted += 1;
                })
              );
              return ctx.result;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const caller = Effect.runFork(desk.operations.wait());
    await run(turns);
    await run(desk.evict);
    expect(await errorOf(Fiber.join(caller))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(interrupted).toBe(1);

    release(gate);
    expect(await run(desk.operations.wait())).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("what a body adds to its scope is released when its call settles", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          hold: Frond.Operation(
            function* (_ctx, fails: boolean) {
              yield* Effect.acquireRelease(
                Effect.sync(() => log.push("held")),
                () => Effect.sync(() => log.push("released"))
              );
              if (fails) {
                return yield* Effect.fail("full" as const);
              }
              return log.length;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    // The body sees its resource held, and the caller is answered once it is released.
    expect(await run(desk.operations.hold(false))).toBe(1);
    expect(log).toEqual(["held", "released"]);
    expect(await errorOf(desk.operations.hold(true))).toEqual({ _tag: "Failed", failure: "full" });
    expect(log).toEqual(["held", "released", "held", "released"]);
    await run(desk.evict);
    await run(turns);
    expect(log).toEqual(["held", "released", "held", "released"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("stop ends a running call with Stopped and waits for its body", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          wait: Frond.Operation(
            function* () {
              yield* Effect.onInterrupt(Effect.never, () =>
                Effect.sync(() => log.push("interrupted"))
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const caller = Effect.runFork(desk.operations.wait());
    await run(turns);
    await run(runtime.stop);
    expect(log).toEqual(["interrupted"]);
    expect(await errorOf(Fiber.join(caller))).toEqual({ _tag: "Interrupted", reason: "Stopped" });
    expect(failures).toEqual([]);
  });

  test("a call after stop answers Stopped, on a handle taken before or after it", async () => {
    const { runtime, failures } = host();
    let bodies = 0;
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* () {
              bodies += 1;
              return yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    class Chair extends Frond.Node(
      {
        name: "Chair",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* () {
              bodies += 1;
              return yield* Effect.void;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(runtime.stop);
    const stopped: Frond.ReadError = { _tag: "Interrupted", reason: "Stopped" };
    expect(await errorOf(desk.operations.book())).toEqual(stopped);
    expect(await errorOf(runtime.handle(Chair).operations.book())).toEqual(stopped);
    expect(bodies).toBe(0);
    expect(failures).toEqual([]);
  });

  test("a caller that leaves aborts its call, and the last one leaving interrupts the body", async () => {
    const { runtime, failures } = host();
    const log: Array<string> = [];
    const gate = open();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          wait: Frond.Operation(
            function* () {
              yield* Effect.onInterrupt(Deferred.await(gate), () =>
                Effect.sync(() => log.push("interrupted"))
              );
              return "done";
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.wait());
    await run(turns);
    const second = Effect.runFork(desk.operations.wait());
    await run(turns);

    await run(Fiber.interrupt(first));
    await run(turns);
    expect(log).toEqual([]);

    await run(Fiber.interrupt(second));
    await run(turns);
    expect(log).toEqual(["interrupted"]);

    release(gate);
    expect(await run(desk.operations.wait())).toBe("done");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a joiner stays answered when the caller that placed the call leaves", async () => {
    const { runtime, failures } = host();
    const gate = open();
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          wait: Frond.Operation(
            function* (_ctx, label: string) {
              yield* Deferred.await(gate);
              return label;
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const first = Effect.runFork(desk.operations.wait("shared"));
    await run(turns);
    const second = Effect.runFork(desk.operations.wait("shared"));
    await run(turns);
    await run(Fiber.interrupt(first));
    release(gate);
    expect(await run(Fiber.join(second))).toBe("shared");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  // The only caller of a running `join` call leaves in the same turn as a second caller makes the
  // same call: which of the two reaches the cell first decides whether the body goes on.
  for (const first of ["join", "leave"] as const) {
    const outcome =
      first === "join"
        ? "the body goes on for the joiner, runs once, and lands"
        : "the body is interrupted, and the second call runs a body of its own";
    test(`${outcome}, when its only caller ${first === "join" ? "leaves just after" : "leaves just before"} a second caller joins it`, async () => {
      const { realm, runtime, failures } = host();
      const gate = open();
      const bodies = { started: 0, interrupted: 0 };
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<{ count: Box<number> }>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed({ count: Box.make(realm, 0) });
            },
            { timeout: "unbounded" }
          ),
          operations: {
            save: Frond.Operation(
              function* (ctx, label: string) {
                return yield* Frond.Journal.stage((stage) =>
                  Effect.gen(function* () {
                    bodies.started += 1;
                    yield* Deferred.await(gate).pipe(
                      Effect.onInterrupt(() =>
                        Effect.sync(() => {
                          bodies.interrupted += 1;
                        })
                      )
                    );
                    yield* Frond.Journal.update(stage, (read, write) => {
                      write(ctx.result.count, read(ctx.result.count) + 1);
                    });
                    return label;
                  })
                );
              },
              { timeout: "unbounded", admission: "join" }
            ),
          },
        }
      ) {}
      const desk = runtime.handle(Desk);
      const { count } = (await run(desk.read)).result;
      const placer = new AbortController();
      const placing = Frond.runEffect(desk.operations.save("shared"), { signal: placer.signal });
      await run(turns);
      expect(bodies.started).toBe(1);
      let joining: Promise<unknown>;
      if (first === "join") {
        joining = Frond.runEffect(desk.operations.save("shared"));
        placer.abort();
      } else {
        placer.abort();
        joining = Frond.runEffect(desk.operations.save("shared"));
      }
      await run(turns);
      release(gate);
      expect(await Promise.all([placing, joining])).toEqual([
        aborted,
        { _tag: "Success", value: "shared" },
      ]);
      expect(bodies).toEqual(
        first === "join" ? { started: 1, interrupted: 0 } : { started: 2, interrupted: 1 }
      );
      expect(peek(realm, count)).toBe(1);
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  // Three callers change over on a running call in one turn: the second joins, the first leaves,
  // the third joins, the second leaves. Some caller waits at every moment, so no moment leaves
  // the call with none to interrupt it for.
  for (const admission of ["join", "latest"] as const) {
    test(`${admission}: the call keeps its one body while callers change over in one turn, as long as some caller waits at every moment`, async () => {
      const { runtime, failures } = host();
      const started = open();
      const gate = open();
      let runs = 0;
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<number>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed(1);
            },
            { timeout: "unbounded" }
          ),
          operations: {
            save: Frond.Operation(
              function* () {
                runs += 1;
                const attempt = runs;
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(gate);
                return attempt;
              },
              { timeout: "unbounded", admission }
            ),
          },
        }
      ) {}
      const desk = runtime.handle(Desk);
      const first = new AbortController();
      const second = new AbortController();
      const placing = Frond.runEffect(desk.operations.save(), { signal: first.signal });
      await run(Deferred.await(started));
      // No turn passes between these four lines.
      const joining = Frond.runEffect(desk.operations.save(), { signal: second.signal });
      first.abort();
      const staying = Frond.runEffect(desk.operations.save());
      second.abort();
      await run(turns);
      release(gate);
      expect(await Promise.all([placing, joining, staying])).toEqual([
        aborted,
        aborted,
        { _tag: "Success", value: 1 },
      ]);
      expect(runs).toBe(1);
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  for (const node of ["at rest", "holding a value"] as const) {
    test(`a call whose caller leaves in the turn it was made, on a node ${node}, starts nothing`, async () => {
      const { runtime, failures } = host();
      const started = { acquires: 0, bodies: 0 };
      class Desk extends Frond.Node(
        {
          name: "Desk",
          key: Frond.Key.singleton(),
          result: Frond.Result.type<number>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              started.acquires += 1;
              return yield* Effect.succeed(1);
            },
            { timeout: "unbounded" }
          ),
          operations: {
            save: Frond.Operation(
              function* () {
                started.bodies += 1;
                yield* Effect.never;
              },
              { timeout: "unbounded", admission: "join" }
            ),
          },
        }
      ) {}
      const desk = runtime.handle(Desk);
      if (node === "holding a value") {
        await run(desk.read);
      }
      const leaving = new AbortController();
      const saving = Frond.runEffect(desk.operations.save(), { signal: leaving.signal });
      leaving.abort();
      expect(await saving).toEqual(aborted);
      await run(turns);
      expect(started).toEqual({ acquires: node === "at rest" ? 0 : 1, bodies: 0 });
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  // Under `latest` a call made with another input supersedes the one in flight. One whose caller
  // left before its job ran supersedes nothing: it never reached the node.
  for (const where of ["runs", "waits"] as const) {
    test(`latest: a call whose caller leaves in the turn it was made does not supersede the call that ${where}`, async () => {
      const { runtime, failures } = host();
      const started = open();
      const gate = open();
      const holder = open();
      const holding = open();
      const bodies: Array<number> = [];
      class Desk extends Frond.Node(
        { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed(1);
            },
            { timeout: "unbounded" }
          ),
          operations: {
            hold: Frond.Operation(
              function* () {
                yield* Deferred.succeed(holding, undefined);
                yield* Deferred.await(holder);
              },
              { timeout: "unbounded", admission: "queue" }
            ),
            save: Frond.Operation(
              function* (_ctx, page: number) {
                bodies.push(page);
                if (page === 1) {
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(gate);
                }
                return page;
              },
              { timeout: "unbounded", admission: "latest" }
            ),
          },
        }
      ) {}
      const desk = runtime.handle(Desk);
      await run(desk.read);
      const held =
        where === "waits" ? Frond.runEffect(desk.operations.hold()) : Promise.resolve(undefined);
      if (where === "waits") {
        await run(Deferred.await(holding));
      }
      const first = Frond.runEffect(desk.operations.save(1));
      await run(where === "runs" ? Deferred.await(started) : turns);
      const controller = new AbortController();
      const second = Frond.runEffect(desk.operations.save(2), { signal: controller.signal });
      controller.abort();
      release(holder);
      await run(turns);
      release(gate);
      expect(await first).toEqual({ _tag: "Success", value: 1 });
      expect(await second).toEqual(aborted);
      await held;
      expect(bodies).toEqual([1]);
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  test("a call whose input is not plain data runs with that very value", async () => {
    const { runtime, failures } = host();
    const seen: Array<unknown> = [];
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          book: Frond.Operation(
            function* (_ctx, input: { readonly at: Date; readonly done: () => void }) {
              seen.push(input);
              input.done();
              return yield* Effect.succeed(input.at.getTime());
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    let done = 0;
    const input = { at: new Date(5), done: () => (done += 1) };

    expect(await run(desk.operations.book(input))).toBe(5);
    expect(seen).toEqual([input]);
    expect(seen[0]).toBe(input);
    expect(done).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("joins a call whose opaque input is the same object, and no other", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let bodies = 0;
    class Upload extends Frond.Node(
      {
        name: "Upload",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* (_ctx, file: Blob) {
              bodies += 1;
              yield* Deferred.await(gate);
              return file.size;
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const upload = runtime.handle(Upload);
    await run(upload.read);
    const one = new Blob(["ab"]);
    const other = new Blob(["ab"]);
    const first = Effect.runFork(upload.operations.send(one));
    await run(turns);
    const again = Effect.runFork(upload.operations.send(one));
    const another = Effect.runFork(upload.operations.send(other));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe(2);
    expect(await run(Fiber.join(again))).toBe(2);
    expect(await run(Fiber.join(another))).toBe(2);
    expect(bodies).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("joins a call made with the same bigint input", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let bodies = 0;
    class Ledger extends Frond.Node(
      {
        name: "Ledger",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          settle: Frond.Operation(
            function* (_ctx, amount: bigint) {
              bodies += 1;
              yield* Deferred.await(gate);
              return amount;
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    const first = Effect.runFork(ledger.operations.settle(5n));
    await run(turns);
    const again = Effect.runFork(ledger.operations.settle(5n));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe(5n);
    expect(await run(Fiber.join(again))).toBe(5n);
    expect(bodies).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a regex match is opaque: the body runs with the caller's array, and only it joins", async () => {
    const { runtime, failures } = host();
    const gate = open();
    const handed: Array<RegExpExecArray> = [];
    class Search extends Frond.Node(
      {
        name: "Search",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          mark: Frond.Operation(
            function* (_ctx, match: RegExpExecArray) {
              handed.push(match);
              yield* Deferred.await(gate);
              return match.index;
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const search = runtime.handle(Search);
    await run(search.read);
    // The same text matched at two places: equal elements, another `index`.
    const one = /a/.exec("a a") as RegExpExecArray;
    const other = /a/.exec("  a") as RegExpExecArray;
    const first = Effect.runFork(search.operations.mark(one));
    await run(turns);
    const again = Effect.runFork(search.operations.mark(one));
    const another = Effect.runFork(search.operations.mark(other));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe(0);
    expect(await run(Fiber.join(again))).toBe(0);
    expect(await run(Fiber.join(another))).toBe(2);
    expect(handed).toEqual([one, other]);
    expect(handed[0]).toBe(one);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an input with a field that is not enumerable is opaque: the body runs with it as it is", async () => {
    const { runtime, failures } = host();
    class Notes extends Frond.Node(
      { name: "Notes", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (_ctx, note: { readonly text: string }) {
              return yield* Effect.succeed(note);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const notes = runtime.handle(Notes);
    const note = Object.defineProperty({ text: "a" }, "draft", { value: true, enumerable: false });
    expect(await run(notes.operations.save(note))).toBe(note);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a dependent's view calls a dependency's operation with an opaque input", async () => {
    const { runtime, failures } = host();
    class Storage extends Frond.Node(
      {
        name: "Storage",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("bucket");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          put: Frond.Operation(
            function* (_ctx, file: Blob) {
              return yield* Effect.succeed(file.size);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    class Uploader extends Frond.Node(
      {
        name: "Uploader",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ storage: Frond.Dependency.on(Storage) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          upload: Frond.Operation(
            function* (ctx, file: Blob) {
              return yield* ctx.dependencies.storage.operations.put(file);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const uploader = runtime.handle(Uploader);

    expect(await run(uploader.operations.upload(new Blob(["abc"])))).toBe(3);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

/**
 * A cart whose `save` stages its count and its label with `ctx.update`, then waits on the next gate
 * in `gates`, if any, then fails when told to.
 */
const cartOf = (realm: Realm, gates: Array<Deferred.Deferred<void>> = []) =>
  class Cart extends Frond.Node(
    {
      name: "Cart",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{
        label: Box<string>;
        count: Box<number>;
        add(amount: number): void;
      }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({
            ...counter(realm),
            label: Box.make(realm, "empty"),
          });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx, input: { readonly count: number; readonly fail?: true }) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (_read, write) => {
                  write(ctx.result.count, input.count);
                });
                yield* Frond.Journal.update(stage, (read, write) => {
                  write(ctx.result.label, `saved ${read(ctx.result.count)}`);
                });
                const gate = gates.shift();
                if (gate !== undefined) {
                  yield* Deferred.await(gate);
                }
                if (input.fail === true) {
                  return yield* Effect.fail("save failed" as const);
                }
                return input.count;
              })
            );
          },
          { timeout: "unbounded", admission: "latest" }
        ),
      },
    }
  ) {};

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

/**
 * A price held stale by hand, whose `save` stages a price of 2, confirms the value, opens `started`
 * and waits on `finish`, counting its bodies in `bodies`; its `add` stages ten more at once.
 */
const priceOf = (
  admission: "queue" | "join",
  started: Deferred.Deferred<void>,
  finish: Deferred.Deferred<void>,
  bodies: { count: number }
) =>
  class Price extends Frond.Node(
    {
      name: "Price",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ $price: Box<number> }>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ $price: Box.make(ctx.realm, 1) });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          function* (ctx) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                bodies.count += 1;
                yield* Frond.Journal.update(stage, (_read, write) => {
                  write(ctx.result.$price, 2);
                });
                yield* Frond.Journal.confirm;
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(finish);
              })
            );
          },
          { admission, timeout: "unbounded" }
        ),
        add: Frond.Operation(
          function* (ctx) {
            return yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) => {
                  write(ctx.result.$price, read(ctx.result.$price) + 10);
                });
                yield* Effect.void;
              })
            );
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {};

/** A price read and marked stale, and what an app sees of it: its price, validity and busy. */
const stalePrice = async (admission: "queue" | "join") => {
  const { realm, runtime, failures } = host();
  const [started, finish] = [open(), open()];
  const bodies = { count: 0 };
  const price = runtime.handle(priceOf(admission, started, finish, bodies));
  const { $price } = (await run(price.read)).result;
  await run(price.validity.invalidate);
  const seen = () =>
    Realm.untracked(realm, (read) => [
      read($price),
      read(price.validity.state)._tag,
      read(price.busy),
    ]);
  return { runtime, failures, price, started, finish, bodies, seen };
};

const aborted = { _tag: "Interrupted", reason: "Aborted" } as const;

describe("an operation body's staged writes", () => {
  test("are held back while the body runs, and land together before its caller is answered", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const cart = runtime.handle(cartOf(realm, [gate]));
    const { count, label } = (await run(cart.read)).result;
    const saving = Effect.runFork(cart.operations.save({ count: 5 }));
    await run(turns);
    expect(peek(realm, count)).toBe(0);
    expect(peek(realm, label)).toBe("empty");
    // Both boxes change in one update, so no watcher sees one without the other.
    const seen: Array<string> = [];
    const unwatch = Realm.watch(
      realm,
      (read) => `${read(count)} ${read(label)}`,
      (both) => {
        seen.push(both);
      }
    );
    release(gate);
    expect(await run(Fiber.join(saving))).toBe(5);
    expect(peek(realm, count)).toBe(5);
    expect(peek(realm, label)).toBe("saved 5");
    expect(seen).toEqual(["5 saved 5"]);
    unwatch();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("are not seen by the body outside its recipes, which see the stage", async () => {
    const { realm, runtime, failures } = host();
    const seen: Array<number> = [];
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number>; add(amount: number): void }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(counter(realm));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  yield* Frond.Journal.update(stage, (_read, write) => {
                    write(ctx.result.count, 7);
                  });
                  seen.push(Realm.untracked(realm, (read) => read(ctx.result.count)));
                  yield* Frond.Journal.update(stage, (read) => {
                    seen.push(read(ctx.result.count));
                  });
                  return yield* Effect.void;
                })
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const cart = runtime.handle(Cart);
    const { count } = (await run(cart.read)).result;
    await run(cart.operations.save());
    // The second recipe ran once in the body and once more as the stage landed.
    expect(seen).toEqual([0, 7, 7]);
    expect(peek(realm, count)).toBe(7);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing when the body fails after writing", async () => {
    const { realm, runtime, failures } = host();
    const cart = runtime.handle(cartOf(realm));
    const { count, label } = (await run(cart.read)).result;
    expect(await errorOf(cart.operations.save({ count: 5, fail: true }))).toEqual({
      _tag: "Failed",
      failure: "save failed",
    });
    expect(peek(realm, count)).toBe(0);
    expect(peek(realm, label)).toBe("empty");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing from a superseded body, and the superseding body lands its own", async () => {
    const { realm, runtime, failures } = host();
    const [first, second] = [open(), open()];
    const cart = runtime.handle(cartOf(realm, [first, second]));
    const { count } = (await run(cart.read)).result;
    const superseded = Effect.runFork(cart.operations.save({ count: 1 }));
    await run(turns);
    const superseding = Effect.runFork(cart.operations.save({ count: 2 }));
    expect(await errorOf(Fiber.join(superseded))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    release(first);
    await run(turns);
    expect(peek(realm, count)).toBe(0);
    release(second);
    expect(await run(Fiber.join(superseding))).toBe(2);
    expect(peek(realm, count)).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("land nothing when its caller leaves or an evict ends the body", async () => {
    const { realm, runtime, failures } = host();
    const cart = runtime.handle(cartOf(realm, [open(), open()]));
    const { count } = (await run(cart.read)).result;
    const left = Effect.runFork(cart.operations.save({ count: 1 }));
    await run(turns);
    await run(Fiber.interrupt(left));
    await run(turns);
    expect(peek(realm, count)).toBe(0);
    const evicted = Effect.runFork(cart.operations.save({ count: 2 }));
    await run(turns);
    await run(cart.evict);
    expect(await errorOf(Fiber.join(evicted))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(peek(realm, count)).toBe(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("that throw as they land end the call in that defect, and nothing lands", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{
          locked: Box<boolean>;
          count: Box<number>;
          add(amount: number): void;
        }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ ...counter(realm), locked: Box.make(realm, false) });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  // The write comes first, so a replay that throws has already written.
                  yield* Frond.Journal.update(stage, (read, write) => {
                    write(ctx.result.count, read(ctx.result.count) + 1);
                    if (read(ctx.result.locked)) {
                      throw new Error("locked");
                    }
                  });
                  yield* Deferred.await(gate);
                  return "saved";
                })
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const cart = runtime.handle(Cart);
    const { count, locked } = (await run(cart.read)).result;
    const saving = Effect.runFork(cart.operations.save());
    await run(turns);
    Realm.update(realm, (_read, write) => {
      write(locked, true);
    });
    release(gate);
    const error = await errorOf(Fiber.join(saving));
    expect(error._tag).toBe("Defect");
    expect(Frond.Report.from(error)).toBeDefined();
    expect(peek(realm, count)).toBe(0);
    expect(readyResult(peek(realm, cart.state))._tag).toBe("Ready");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("leave a write through the result's own method unstaged: it shows at once", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    class Cart extends Frond.Node(
      {
        name: "Cart",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ count: Box<number>; add(amount: number): void }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(counter(realm));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          add: Frond.Operation(
            function* (ctx) {
              ctx.result.add(1);
              yield* Deferred.await(gate);
              return yield* Effect.fail("add failed" as const);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const cart = runtime.handle(Cart);
    const { count } = (await run(cart.read)).result;
    const adding = Effect.runFork(cart.operations.add());
    await run(turns);
    expect(peek(realm, count)).toBe(1);
    release(gate);
    expect((await errorOf(Fiber.join(adding)))._tag).toBe("Failed");
    expect(peek(realm, count)).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  // The caller leaves in the same turn as the body is let finish, so the body's section ends
  // before the caller's leaving reaches it; the caller was answered as it left, and the stage whose
  // section ended lands all the same.
  for (const order of ["after", "before"] as const) {
    test(`land with their validity word, though the only caller leaves just ${order} the body is let finish`, async () => {
      const { runtime, failures, price, started, finish, seen } = await stalePrice("queue");
      const leaving = new AbortController();
      const saving = Frond.runEffect(price.operations.save(), { signal: leaving.signal });
      await run(Deferred.await(started));
      if (order === "before") {
        leaving.abort();
      }
      release(finish);
      if (order === "after") {
        leaving.abort();
      }
      expect(await saving).toEqual(aborted);
      await run(turns);
      expect(seen()).toEqual([2, "Current", false]);
      await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }

  // Two callers share one `join` body, with a call of another operation queued behind it; the
  // callers named leave in the same turn as the body is let finish.
  for (const survivor of ["neither", "first", "second"] as const) {
    for (const order of ["after", "before"] as const) {
      const outcome =
        survivor === "neither"
          ? "land though neither caller stays, and the queued call runs on what landed"
          : `land for the ${survivor} caller, who stays, and the queued call runs on what landed`;
      test(`${outcome}, when ${survivor === "neither" ? "both callers of a joined body leave" : "the other caller of a joined body leaves"} just ${order} it is let finish`, async () => {
        const { runtime, failures, price, started, finish, bodies, seen } =
          await stalePrice("join");
        const [first, second] = [new AbortController(), new AbortController()];
        const placing = Frond.runEffect(price.operations.save(), { signal: first.signal });
        await run(Deferred.await(started));
        const joining = Frond.runEffect(price.operations.save(), { signal: second.signal });
        const adding = Frond.runEffect(price.operations.add());
        await run(turns);
        const leave = () => {
          if (survivor !== "first") {
            first.abort();
          }
          if (survivor !== "second") {
            second.abort();
          }
        };
        if (order === "before") {
          leave();
        }
        release(finish);
        if (order === "after") {
          leave();
        }
        const answers = await Promise.all([placing, joining, adding]);
        await run(turns);
        expect(bodies.count).toBe(1);
        expect(answers).toEqual([
          survivor === "first" ? { _tag: "Success", value: undefined } : aborted,
          survivor === "second" ? { _tag: "Success", value: undefined } : aborted,
          { _tag: "Success", value: undefined },
        ]);
        expect(seen()).toEqual([12, "Current", false]);
        await run(runtime.stop);
        expect(failures).toEqual([]);
      });
    }
  }
});

// Compiled, never run: the operation types a consumer meets.
export const typeContract = () => {
  class Desk extends Frond.Node(
    {
      name: "Desk",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ seats: number }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (_ctx) {
          return yield* Effect.succeed({ seats: 4 });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* (ctx, guests: number) {
            const seats: number = ctx.result.seats;
            if (guests > seats) {
              return yield* Frond.Failure.classify(Effect.fail(new Full(seats)), {
                Full: { recovery: "retry", report: "expected", fields: ["seats"] },
              });
            }
            return guests;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
        reset: Frond.Operation(
          function* () {
            yield* Effect.void;
          },
          { timeout: "unbounded", admission: "latest" }
        ),
        scoped: Frond.Operation(
          function* () {
            return yield* Effect.acquireRelease(Effect.succeed(1), () => Effect.void);
          },
          { timeout: "unbounded", admission: "join" }
        ),
        note: Frond.Operation(
          function* (_ctx, _note?: { readonly text: string }) {
            yield* Effect.void;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}

  const calls = Effect.flatMap(
    Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }),
    (runtime) => {
      const desk = runtime.handle(Desk);
      const booked: Effect.Effect<number, Frond.ReadError> = desk.operations.book(2);
      const reset: Effect.Effect<void, Frond.ReadError> = desk.operations.reset();
      const scoped: Effect.Effect<number, Frond.ReadError> = desk.operations.scoped();
      // @ts-expect-error the input is the body's second parameter
      // @effect-diagnostics-next-line floatingEffect:off
      desk.operations.book("two");
      // @ts-expect-error an operation the node does not declare
      desk.operations.cancel();
      // An optional input may be left out, or handed.
      const unnoted: Effect.Effect<void, Frond.ReadError> = desk.operations.note();
      const noted: Effect.Effect<void, Frond.ReadError> = desk.operations.note({ text: "late" });
      // @ts-expect-error a required input is never left out
      // @effect-diagnostics-next-line floatingEffect:off
      desk.operations.book();
      return Effect.all([booked, reset, scoped, unnoted, noted]);
    }
  );

  Frond.Node(
    {
      name: "UnknownTag",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* () {
            return yield* Frond.Failure.classify(Effect.fail(new Full(1)), {
              // @ts-expect-error a tag the wrapped Effect cannot fail with
              Empty: { recovery: "retry", report: "expected" },
            });
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  );

  Frond.Node(
    {
      name: "UnknownField",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* () {
            return yield* Frond.Failure.classify(Effect.fail(new Full(1)), {
              Full: {
                recovery: "retry",
                report: "expected",
                // @ts-expect-error a field the failure does not have
                fields: ["rows"],
              },
            });
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  );

  Frond.Node(
    {
      name: "NoAdmission",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        book: Frond.Operation(
          function* () {
            yield* Effect.void;
          },
          // @ts-expect-error every operation names its admission
          {}
        ),
      },
    }
  );

  // An input that is not plain data is the caller's value as it is: the body runs with it.
  const tag: unique symbol = Symbol("tag");
  Frond.Node(
    {
      name: "OpaqueInput",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        dated: Frond.Operation(function* (_ctx, _input: { readonly at: Date }) {}, {
          timeout: "unbounded",
          admission: "queue",
        }),
        opaque: Frond.Operation(function* (_ctx, _input: unknown) {}, {
          timeout: "unbounded",
          admission: "queue",
        }),
        handed: Frond.Operation(function* (_ctx, _input: () => void) {}, {
          timeout: "unbounded",
          admission: "queue",
        }),
        tagged: Frond.Operation(function* (_ctx, _input: { readonly [tag]: string }) {}, {
          timeout: "unbounded",
          admission: "queue",
        }),
      },
    }
  );

  return calls;
};

describe("a queued call whose caller leaves while an invalidation of the node runs", () => {
  // The caller leaves from an invalidation's continuation as the work ahead of its call settles:
  // its resume is gone at once, while its leave reaches the node a job later. Once its last caller
  // has left, a call still waiting for the lane never runs, so its body never starts and its writes
  // never land, whatever ran ahead of it.
  const deserted = (ahead: "operation" | "acquire" | "refresh") =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          const bodies: Array<string> = [];
          const runtime = yield* Testing.start();
          const { realm } = runtime;
          const saved = Box.make(realm, "no");
          class Desk extends Frond.Node(
            {
              name: "Desk",
              key: Frond.Key.singleton(),
              result: Frond.Result.type<number>(),
              resultValidity: { policy: "manual" },
            },
            {
              acquire: Frond.Acquire(
                function* () {
                  if (ahead === "acquire") {
                    yield* Deferred.succeed(started, undefined);
                    yield* Deferred.await(gate);
                  }
                  return yield* Effect.succeed(1);
                },
                { timeout: "unbounded" }
              ),
              operations: {
                first: Frond.Operation(
                  function* () {
                    yield* Deferred.succeed(started, undefined);
                    yield* Deferred.await(gate);
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
                save: Frond.Operation(
                  function* () {
                    return yield* Frond.Journal.stage((stage) =>
                      Effect.gen(function* () {
                        bodies.push("save");
                        yield* Frond.Journal.update(stage, (_read, write) => {
                          write(saved, "yes");
                        });
                        yield* Effect.void;
                      })
                    );
                  },
                  { timeout: "unbounded", admission: "queue" }
                ),
              },
              refresh: Frond.Refresh(
                function* () {
                  if (ahead === "refresh") {
                    yield* Deferred.succeed(started, undefined);
                    yield* Deferred.await(gate);
                  }
                },
                { timeout: "unbounded" }
              ),
            }
          ) {}
          const desk = runtime.handle(Desk);
          const invalidate = desk.validity.invalidate;
          if (invalidate === undefined) {
            throw new Error("a manual node has invalidate");
          }
          let work: Fiber.Fiber<unknown, unknown>;
          if (ahead === "acquire") {
            work = yield* Effect.forkChild(desk.read);
          } else {
            yield* desk.read;
            work = yield* Effect.forkChild(
              ahead === "operation" ? desk.operations.first() : desk.refresh()
            );
          }
          yield* Deferred.await(started);
          const saving = yield* Effect.forkChild(desk.operations.save());
          yield* turns;
          yield* Effect.forkChild(Effect.andThen(invalidate, Fiber.interrupt(saving)), {
            startImmediately: true,
          });
          yield* Deferred.succeed(gate, undefined);
          const left = yield* Fiber.await(saving);
          const ran = yield* Fiber.await(work);
          yield* turns;
          expect(Exit.isFailure(left) && Cause.hasInterruptsOnly(left.cause)).toBe(true);
          expect(Exit.isSuccess(ran)).toBe(true);
          expect(bodies).toEqual([]);
          expect(Realm.untracked(realm, (read) => read(saved))).toBe("no");
          yield* runtime.stop;
        }),
        TestClock.layer()
      )
    );

  test("never runs its body behind an operation", () => deserted("operation"));
  test("never runs its body behind an acquire", () => deserted("acquire"));
  test("never runs its body behind a refresh", () => deserted("refresh"));
});

describe("a write a body's own fiber makes after its stage's section ended", () => {
  test("shows nothing, is held by nothing, and is reported", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const written = open();
    let finalized = 0;
    const registry = new FinalizationRegistry<string>(() => {
      finalized += 1;
    });
    class Draft extends Frond.Node(
      {
        name: "Draft",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ text: Box<string>; scope: Scope.Scope }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return { text: Box.make(ctx.realm, ""), scope: yield* Effect.scope };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  // Work the body leaves running in its incarnation's scope, which the acquire kept in
                  // the result, and which writes into the stage once it has landed.
                  yield* Effect.forkIn(
                    Effect.gen(function* () {
                      yield* Deferred.await(gate);
                      const late = { text: "late" };
                      registry.register(late, "late");
                      yield* Effect.ensuring(
                        Frond.Journal.update(stage, (_read, write) => {
                          write(ctx.result.text, late.text);
                        }),
                        Effect.sync(() => release(written))
                      );
                    }),
                    ctx.result.scope
                  );
                })
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const draft = runtime.handle(Draft);
    const { text } = (await run(draft.read)).result;
    await run(draft.operations.save());
    release(gate);
    await run(Deferred.await(written));
    for (let round = 0; round < 20 && finalized === 0; round += 1) {
      await run(turns);
      await new Promise((resolve) => setTimeout(resolve, 1));
      Bun.gc(true);
    }

    expect(peek(realm, text)).toBe("");
    expect(finalized).toBe(1);
    await run(runtime.stop);
    expect(failures.map((failure) => String(failure))).toEqual([
      'Error: frond: Journal.update into a stage of the operation "save" after its section ended; ' +
        "join a fiber the section forks before Journal.stage's section returns, and put cleanup " +
        "around the stage, not inside it",
    ]);
  });
});

describe("a dependency's call an operation body forwards", () => {
  const nodes = () => {
    const boom = new Error("boom");
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* (_ctx, dies: boolean) {
              return yield* dies ? Effect.die(boom) : Effect.fail("offline" as const);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    class Outbox extends Frond.Node(
      {
        name: "Outbox",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          flush: Frond.Operation(
            function* (ctx, dies: boolean) {
              return yield* ctx.dependencies.transport.operations.send(dies);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    return { boom, Transport, Outbox };
  };

  test("answers its defect as a defect, as the direct call does", async () => {
    const { runtime, failures } = host();
    const { boom, Transport, Outbox } = nodes();
    expect(await errorOf(runtime.handle(Transport).operations.send(true))).toEqual({
      _tag: "Defect",
      defect: boom,
    });
    expect(await errorOf(runtime.handle(Outbox).operations.flush(true))).toEqual({
      _tag: "Defect",
      defect: boom,
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("answers its declared failure as the forwarding body's own failure, as typed", async () => {
    const { runtime, failures } = host();
    const { Outbox } = nodes();
    expect(await errorOf(runtime.handle(Outbox).operations.flush(false))).toEqual({
      _tag: "Failed",
      failure: { _tag: "Failed", failure: "offline" },
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("an operation whose input parameter is not annotated", () => {
  test("takes no input, as one without the parameter does", async () => {
    class Counter extends Frond.Node(
      { name: "Counter", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          reset: Frond.Operation(
            function* (context, _input) {
              yield* Effect.void;
              return context.result;
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const { runtime, failures } = host();
    const answer: number = await run(runtime.handle(Counter).operations.reset());
    expect(answer).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a call's callers hear of its end only once its body has released", () => {
  // A desk whose `reserve` and refresh each hold a seat: the finalizer takes a second of virtual
  // time to give it back, and `order` records the release and each caller's answer as they happen.
  const deskOf = (order: Array<string>, started: Deferred.Deferred<void>) =>
    class Desk extends Frond.Node(
      { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                yield* Effect.sleep("1 second");
                order.push("released");
              })
            );
            yield* Deferred.succeed(started, undefined);
            yield* Effect.never;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          reserve: Frond.Operation(
            function* () {
              yield* Effect.addFinalizer(() =>
                Effect.gen(function* () {
                  yield* Effect.sleep("1 second");
                  order.push("released");
                })
              );
              yield* Deferred.succeed(started, undefined);
              yield* Effect.never;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {};

  const answered = (order: Array<string>) => (error: { readonly _tag: string }) =>
    Effect.sync(() => {
      order.push("reason" in error ? String(error.reason) : error._tag);
    });

  test("an evict answers the running call's caller after its finalizer", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const order: Array<string> = [];
          const runtime = yield* Testing.start();
          const desk = runtime.handle(deskOf(order, started));
          const call = yield* Effect.forkChild(
            Effect.flatMap(Effect.flip(desk.operations.reserve()), answered(order))
          );
          yield* Deferred.await(started);
          yield* desk.evict;
          yield* TestClock.adjust("2 seconds");
          yield* Fiber.join(call);
          yield* runtime.stop;
          expect(order).toEqual(["released", "Evicted"]);
        }),
        TestClock.layer()
      )
    ));

  test("a stop answers the running call's caller after its finalizer", async () => {
    const { runtime, failures } = host();
    const started = open();
    const gate = open();
    const order: Array<string> = [];
    class Desk extends Frond.Node(
      { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          reserve: Frond.Operation(
            function* () {
              // The finalizer holds until the test opens the gate, whatever the clock does.
              yield* Effect.addFinalizer(() =>
                Effect.gen(function* () {
                  yield* Deferred.await(gate);
                  order.push("released");
                })
              );
              release(started);
              yield* Effect.never;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const call = Effect.runFork(
      Effect.flatMap(Effect.flip(desk.operations.reserve()), answered(order))
    );
    await run(Deferred.await(started));
    const stopping = Effect.runFork(runtime.stop);
    await run(turns);
    expect(order).toEqual([]);
    release(gate);
    await run(Fiber.join(call));
    await run(Fiber.join(stopping));
    expect(order).toEqual(["released", "Stopped"]);
    expect(failures).toEqual([]);
  });

  test("an evict answers a running refresh's caller after its finalizer", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const order: Array<string> = [];
          const runtime = yield* Testing.start();
          const desk = runtime.handle(deskOf(order, started));
          yield* desk.read;
          const call = yield* Effect.forkChild(
            Effect.flatMap(Effect.flip(desk.refresh()), answered(order))
          );
          yield* Deferred.await(started);
          yield* desk.evict;
          yield* TestClock.adjust("2 seconds");
          yield* Fiber.join(call);
          yield* runtime.stop;
          expect(order).toEqual(["released", "Evicted"]);
        }),
        TestClock.layer()
      )
    ));

  test("a caller that leaves while the body releases is answered at once", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const order: Array<string> = [];
          const runtime = yield* Testing.start();
          const desk = runtime.handle(deskOf(order, started));
          const call = yield* Effect.forkChild(desk.operations.reserve());
          yield* Deferred.await(started);
          yield* desk.evict;
          yield* Fiber.interrupt(call);
          expect(order).toEqual([]);
          yield* TestClock.adjust("2 seconds");
          yield* runtime.stop;
          expect(order).toEqual(["released"]);
        }),
        TestClock.layer()
      )
    ));

  test("busy stays true while an evicted call's body releases, and turns false once it has", async () => {
    const { realm, runtime } = host();
    const cancelled = open();
    class Upload extends Frond.Node(
      { name: "Upload", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* () {
              // A request whose cancel the server acknowledges a moment later.
              return yield* Effect.onInterrupt(Effect.never, () => Deferred.await(cancelled));
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const upload = runtime.handle(Upload);
    await run(upload.read);
    const busy = () => Realm.untracked(realm, (read) => read(upload.busy));
    const call = Effect.runFork(Effect.flip(upload.operations.send()));
    await run(turns);
    const running = busy();
    await run(upload.evict);
    await run(turns);
    const releasing = busy();
    release(cancelled);
    expect(await run(Fiber.join(call))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect([running, releasing, busy()]).toEqual([true, true, false]);
    await run(runtime.stop);
  });
});

describe("a call whose last caller leaves as its body ends", () => {
  // A price whose `save` stages a write of 2 and marks the value current, then waits for `finish`;
  // `add` adds 10 in its turn. The value starts at 1 and marked stale, so a call that lands shows
  // in both the price and its validity.
  const priceOf = (started: Deferred.Deferred<void>, finish: Deferred.Deferred<void>) => {
    const saves = { count: 0 };
    class Price extends Frond.Node(
      {
        name: "Price",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ $price: Box<number> }>(),
        resultValidity: { policy: "manual" },
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed({ $price: Box.make(ctx.realm, 1) });
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.void;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  saves.count += 1;
                  yield* Frond.Journal.update(stage, (_read, write) => {
                    write(ctx.result.$price, 2);
                  });
                  yield* Frond.Journal.confirm;
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(finish);
                })
              );
            },
            { admission: "join", timeout: "unbounded" }
          ),
          add: Frond.Operation(
            function* (ctx) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  yield* Frond.Journal.update(stage, (read, write) => {
                    write(ctx.result.$price, read(ctx.result.$price) + 10);
                  });
                  yield* Effect.void;
                })
              );
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    return { Price, saves };
  };

  // The price, its validity, and whether its lane is busy.
  const snapshot = (
    runtime: TestRuntime,
    handle: { readonly validity: Frond.Validity; readonly busy: Computed<boolean> },
    $price: Box<number>
  ) =>
    Realm.untracked(runtime.realm, (read) => [
      read($price),
      read(handle.validity.state)._tag,
      read(handle.busy),
    ]);

  for (const first of ["leaves", "ends"] as const) {
    test(`lands when the caller leaves in the turn its body ends, and the body ${first} first`, async () => {
      const started = open();
      const finish = open();
      const { Price } = priceOf(started, finish);
      await using runtime = await run(Testing.start());
      const handle = runtime.handle(Price);
      const { $price } = (await run(handle.read)).result;
      await run(handle.validity.invalidate);
      const controller = new AbortController();
      const call = Frond.runEffect(handle.operations.save(), { signal: controller.signal });
      await run(Deferred.await(started));
      // Both happen in one turn: the body's section ends before the leave reaches it, so its stage
      // lands, though the caller was answered as it left.
      if (first === "leaves") {
        controller.abort();
      }
      release(finish);
      if (first === "ends") {
        controller.abort();
      }
      expect(await call).toEqual({ _tag: "Interrupted", reason: "Aborted" });
      await run(Testing.settle(runtime));
      expect(snapshot(runtime, handle, $price)).toEqual([2, "Current", false]);
    });
  }

  for (const remaining of ["neither", "the first", "the second"] as const) {
    for (const first of ["leave", "end"] as const) {
      test(`a queued call runs after it, with ${remaining} of two joined callers remaining, when the ${first === "leave" ? "callers leave" : "body ends"} first`, async () => {
        const started = open();
        const finish = open();
        const { Price, saves } = priceOf(started, finish);
        await using runtime = await run(Testing.start());
        const handle = runtime.handle(Price);
        const { $price } = (await run(handle.read)).result;
        await run(handle.validity.invalidate);
        const placer = new AbortController();
        const placed = Frond.runEffect(handle.operations.save(), { signal: placer.signal });
        await run(Deferred.await(started));
        const joiner = new AbortController();
        const joined = Frond.runEffect(handle.operations.save(), { signal: joiner.signal });
        const queued = Frond.runEffect(handle.operations.add());
        await run(Effect.yieldNow);
        const leave = () => {
          if (remaining !== "the first") {
            placer.abort();
          }
          if (remaining !== "the second") {
            joiner.abort();
          }
        };
        if (first === "leave") {
          leave();
        }
        release(finish);
        if (first === "end") {
          leave();
        }
        const answers = await Promise.all([placed, joined, queued]);
        await run(Testing.settle(runtime));
        expect(saves.count).toBe(1);
        expect(answers.map((answer) => answer._tag)).toEqual([
          remaining === "the first" ? "Success" : "Interrupted",
          remaining === "the second" ? "Success" : "Interrupted",
          "Success",
        ]);
        // The save's section ended in that turn, so it lands whoever stays, and the queued call's
        // 10 shows over it.
        expect(snapshot(runtime, handle, $price)).toEqual([12, "Current", false]);
      });
    }
  }
});
