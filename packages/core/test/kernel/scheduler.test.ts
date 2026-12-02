import { describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { makeScheduler, type Scheduler } from "../../src/kernel/scheduler";

/** Answers once every task scheduled before it, and its own job, have run. */
const settled = (scheduler: Scheduler): Promise<void> =>
  new Promise((resolve) => scheduler.post("Settle", () => [], resolve));

describe("the scheduler", () => {
  test("a posted job never runs on the stack that posted it", async () => {
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler());
    const inner = Promise.withResolvers<void>();
    scheduler.post("outer", () => {
      scheduler.post(
        "inner",
        () => {
          log.push("inner");
          return [];
        },
        inner.resolve
      );
      log.push("outer done");
      return [];
    });
    log.push("posted");
    await inner.promise;
    expect(log).toEqual(["posted", "outer done", "inner"]);
  });

  // An output is caller code: it runs right after its job has returned and its label is cleared, in
  // order, never on a job's stack. A job posted meanwhile runs after them.
  test("outputs run in order after their job, never on a job's stack", async () => {
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler());
    const second = Promise.withResolvers<void>();
    const probe = (name: string) => () => {
      log.push(scheduler.running() === undefined ? name : `${name} on a job's stack`);
    };
    scheduler.post("first", () => {
      scheduler.post(
        "second",
        () => {
          log.push("second");
          return [probe("second's output")];
        },
        second.resolve
      );
      log.push("first");
      return [probe("first's output"), probe("first's other output")];
    });
    await second.promise;
    expect(log).toEqual([
      "first",
      "first's output",
      "first's other output",
      "second",
      "second's output",
    ]);
  });

  test("a job an output posts runs behind every task already scheduled", async () => {
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler());
    const posted = Promise.withResolvers<void>();
    scheduler.post("first", () => [
      () => {
        log.push("output 1");
        scheduler.post(
          "posted by output 1",
          () => {
            log.push("job");
            return [];
          },
          posted.resolve
        );
      },
      () => log.push("output 2"),
    ]);
    scheduler.post("already scheduled", () => {
      log.push("already scheduled");
      return [];
    });
    await posted.promise;
    expect(log).toEqual(["output 1", "output 2", "already scheduled", "job"]);
  });

  test("done runs after the job's outputs, and still runs when the job throws", async () => {
    const failures: Array<unknown> = [];
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler((error) => failures.push(error)));
    scheduler.post(
      "answers",
      () => [() => log.push("output")],
      () => log.push("done")
    );
    scheduler.post(
      "throws",
      () => {
        throw new Error("boom");
      },
      () => log.push("done after a throw")
    );
    // The throw is reported in a task of its own, scheduled behind the first settle.
    await settled(scheduler);
    await settled(scheduler);
    expect(log).toEqual(["output", "done", "done after a throw"]);
    expect(failures).toEqual([new Error("boom")]);
  });

  test("a job or an output that throws does not stop the jobs behind it", async () => {
    const failures: Array<unknown> = [];
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler((error) => failures.push(error)));
    scheduler.post("throws", () => {
      throw new Error("job");
    });
    scheduler.post("output throws", () => [
      () => {
        throw new Error("output");
      },
      () => log.push("next output"),
    ]);
    scheduler.post("after", () => {
      log.push("after");
      return [];
    });
    await settled(scheduler);
    await settled(scheduler);
    expect(log).toEqual(["next output", "after"]);
    expect(failures).toEqual([new Error("job"), new Error("output")]);
  });

  // The scheduler has no lifetime: whatever owns the instances owns their shutdown, so cleanup
  // posted while that shutdown runs is never dropped.
  test("a job posted after its maker's effect ended still runs", async () => {
    const log: Array<string> = [];
    const scheduler = await Effect.runPromise(makeScheduler());
    scheduler.post("late", () => {
      log.push("late");
      return [];
    });
    await settled(scheduler);
    expect(log).toEqual(["late"]);
  });

  // Each wait names its own target: a job's `done` waits for that job, and an outside fiber that
  // keeps posting cannot hold it.
  test("an outside poster does not hold a job's done", async () => {
    const scheduler = await Effect.runPromise(makeScheduler());
    let ticks = 0;
    const ticker = Effect.runFork(
      Effect.gen(function* () {
        for (; ticks < 500; ticks += 1) {
          scheduler.post("Tick", () => []);
          yield* Effect.yieldNow;
        }
      })
    );
    await settled(scheduler);
    const at = ticks;
    await Effect.runPromise(Fiber.interrupt(ticker));
    expect(at).toBeLessThan(50);
  });
});
