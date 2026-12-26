// Probes of the journal prototype: when a stage lands, what watchers see, how validity rides a
// stage, and what lands from a stage a body opens on its way out.
import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { errorOf, host, open, release, run, turns } from "../runtime/runtimeTestFixtures";

const peek = <V>(realm: Realm, box: Box<V>): V => Realm.untracked(realm, (read) => read(box));

interface Ledger {
  readonly $status: Box<string>;
  readonly $log: Box<ReadonlyArray<string>>;
}

const note = (stage: Frond.Journal.Stage, ledger: Ledger, line: string) =>
  Frond.Journal.update(stage, (read, write) => {
    write(ledger.$log, [...read(ledger.$log), line]);
  });

const set = (stage: Frond.Journal.Stage, ledger: Ledger, status: string) =>
  Frond.Journal.update(stage, (_read, write) => {
    write(ledger.$status, status);
  });

/** Gates by name, for an operation whose input must stay plain data to be compared. */
const gates = new Map<string, Deferred.Deferred<void>>();
const gateOf = (name: string): Deferred.Deferred<void> => {
  const known = gates.get(name);
  if (known !== undefined) return known;
  const made = Deferred.makeUnsafe<void>();
  gates.set(name, made);
  return made;
};

interface Plan {
  /** Waits on this after the first stage, before answering. */
  readonly gate?: Deferred.Deferred<void>;
  readonly fail?: true;
}

const ledgerOf = (
  realm: Realm,
  admission: Frond.Admission = "queue",
  timeout: Frond.Timeout = "unbounded",
  counter = { refreshes: 0 }
) =>
  class LedgerNode extends Frond.Node(
    {
      name: "Ledger",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<Ledger>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({
            $status: Box.make(realm, "idle"),
            $log: Box.make<ReadonlyArray<string>>(realm, []),
          });
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          counter.refreshes += 1;
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
      operations: {
        // A plain save: a stage lands, then the body waits before it answers.
        save: Frond.Operation(
          function* (ctx, plan: Plan) {
            yield* Frond.Journal.stage((stage) => set(stage, ctx.result, "saved"));
            if (plan.gate !== undefined) yield* Deferred.await(plan.gate);
            if (plan.fail === true) return yield* Effect.fail("refused" as const);
            return "done";
          },
          { timeout, admission }
        ),
        // An optimistic stage that stays open while the body waits.
        guess: Frond.Operation(
          function* (ctx, plan: Plan) {
            yield* Frond.Journal.stage(
              (stage) =>
                Effect.gen(function* () {
                  yield* set(stage, ctx.result, "guessed");
                  if (plan.gate !== undefined) yield* Deferred.await(plan.gate);
                  if (plan.fail === true) return yield* Effect.fail("refused" as const);
                }),
              { optimistic: true }
            );
          },
          { timeout, admission }
        ),
        // Data and a word in one stage.
        stale: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* set(stage, ctx.result, "changed");
                yield* Frond.Journal.invalidate;
              })
            );
          },
          { timeout, admission }
        ),
        // Invalidates in one stage, then confirms in the next.
        twoWords: Frond.Operation(
          function* (ctx, plan: Plan) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* note(stage, ctx.result, "sent");
                yield* Frond.Journal.invalidate;
              })
            );
            if (plan.gate !== undefined) yield* Deferred.await(plan.gate);
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* note(stage, ctx.result, "fresh");
                yield* Frond.Journal.confirm;
              })
            );
          },
          { timeout, admission }
        ),
        // An inner stage inside an outer one that fails.
        nested: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.stage((stage) => note(stage, ctx.result, "inner"));
                yield* note(stage, ctx.result, "outer");
                return yield* Effect.fail("outer failed" as const);
              })
            );
          },
          { timeout, admission }
        ),
        // A recipe that writes through Realm.update, as a form's reset() does inside a recipe.
        directInRecipe: Frond.Operation(
          function* (ctx) {
            yield* Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (_read, write) => {
                write(ctx.result.$status, "moved");
                Realm.update(realm, (_inner, direct) => {
                  direct(ctx.result.$log, ["reset"]);
                });
              })
            );
          },
          { timeout, admission }
        ),
        // A fiber forked inside a stage writes after the stage closed.
        forked: Frond.Operation(
          function* (ctx, plan: Plan) {
            const gate = plan.gate ?? Deferred.makeUnsafe<void>();
            yield* Frond.Journal.stage((stage) =>
              Effect.gen(function* () {
                yield* note(stage, ctx.result, "in time");
                yield* Effect.forkDetach(
                  Effect.andThen(Deferred.await(gate), note(stage, ctx.result, "late"))
                );
              })
            );
            return "closed";
          },
          { timeout, admission }
        ),
        // Records "sending" on the main path, then "unknown" on its way out if it did not finish.
        send: Frond.Operation(
          function* (ctx, plan: Plan) {
            yield* Frond.Journal.stage((stage) => set(stage, ctx.result, "sending"));
            return yield* Effect.onExit(
              Effect.gen(function* () {
                if (plan.gate !== undefined) yield* Deferred.await(plan.gate);
                yield* Frond.Journal.stage((stage) => set(stage, ctx.result, "sent"));
              }),
              (exit) =>
                exit._tag === "Success"
                  ? Effect.void
                  : Frond.Journal.stage((stage) => set(stage, ctx.result, "unknown"))
            );
          },
          { timeout, admission }
        ),
        // Records "<label> sending", then "<label> sent", or on its way out "<label> unknown"
        // once the gate "<label> exit" opens.
        relabel: Frond.Operation(
          function* (ctx, label: string) {
            yield* Frond.Journal.stage((stage) => set(stage, ctx.result, `${label} sending`));
            return yield* Effect.onExit(
              Effect.gen(function* () {
                yield* Deferred.await(gateOf(label));
                yield* Frond.Journal.stage((stage) => set(stage, ctx.result, `${label} sent`));
              }),
              (exit) =>
                exit._tag === "Success"
                  ? Effect.void
                  : Effect.andThen(
                      Deferred.await(gateOf(`${label} exit`)),
                      Frond.Journal.stage((stage) => set(stage, ctx.result, `${label} unknown`))
                    )
            );
          },
          { timeout, admission }
        ),
        // The withdrawal shape: "sending", then the outcome on the way out, then a later stage
        // that reads what the earlier ones landed and records it.
        withdraw: Frond.Operation(
          function* (ctx, plan: Plan) {
            const { $status, $log } = ctx.result;
            yield* Frond.Journal.stage((stage) => set(stage, ctx.result, "sending"));
            yield* Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (read, write) => {
                write($log, [...read($log), `main read ${read($status)}`]);
              })
            );
            return yield* Effect.gen(function* () {
              if (plan.gate !== undefined) yield* Deferred.await(plan.gate);
              if (plan.fail === true) return yield* Effect.fail("unreachable" as const);
            }).pipe(
              Effect.onExit((exit) =>
                exit._tag === "Success"
                  ? Frond.Journal.stage((stage) => set(stage, ctx.result, "sent"))
                  : Frond.Journal.stage((stage) => set(stage, ctx.result, "unknown"))
              ),
              Effect.onError(() =>
                Frond.Journal.stage((stage) =>
                  Frond.Journal.update(stage, (read, write) => {
                    write($log, [...read($log), `exit read ${read($status)}`]);
                    if (read($status) === "sending") write($status, "editing");
                  })
                )
              )
            );
          },
          { timeout, admission }
        ),
      },
    }
  ) {};

describe("a journal stage", () => {
  test("lands as its section ends, before the call answers", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status } = (await run(ledger.read)).result;
    const heard: Array<string> = [];
    const stop = Realm.watch(
      realm,
      (read) => read($status),
      (status) => void heard.push(status)
    );
    const call = Effect.runFork(ledger.operations.save({ gate }));
    await run(turns);
    expect(heard).toEqual(["saved"]);
    release(gate);
    expect(await run(Fiber.join(call))).toBe("done");
    stop();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("stays landed when the call fails after it", async () => {
    const { realm, runtime } = host();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status } = (await run(ledger.read)).result;
    await run(Effect.flip(ledger.operations.save({ fail: true })));
    expect(peek(realm, $status)).toBe("saved");
    await run(runtime.stop);
  });

  test("optimistic shows at once and is taken back as its section fails", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status } = (await run(ledger.read)).result;
    const call = Effect.runFork(Effect.flip(ledger.operations.guess({ gate, fail: true })));
    await run(turns);
    expect(peek(realm, $status)).toBe("guessed");
    release(gate);
    await run(Fiber.join(call));
    expect(peek(realm, $status)).toBe("idle");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("lands its data and its invalidate in one update", async () => {
    const { realm, runtime, failures } = host();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status } = (await run(ledger.read)).result;
    const heard: Array<[string, string]> = [];
    const stop = Realm.watch(
      realm,
      (read) => [read($status), read(ledger.validity.state)._tag] as [string, string],
      (pair) => void heard.push(pair)
    );
    await run(ledger.operations.stale());
    // One notification holding both, never the data with the old validity.
    expect(heard[0]).toEqual(["changed", "Stale"]);
    expect(heard.length).toBeGreaterThan(0);
    stop();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an inner stage rolls back with the outer one", async () => {
    const { realm, runtime } = host();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $log } = (await run(ledger.read)).result;
    await run(Effect.flip(ledger.operations.nested()));
    expect(peek(realm, $log)).toEqual([]);
    await run(runtime.stop);
  });

  test("a write from a forked fiber after the stage closed is a reported defect", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $log } = (await run(ledger.read)).result;
    expect(await run(ledger.operations.forked({ gate }))).toBe("closed");
    release(gate);
    await run(turns);
    expect(peek(realm, $log)).toEqual(["in time"]);
    expect(failures.map((failure) => String(failure))).toEqual([
      'Error: frond: Journal.update into a stage of the operation "forked" after its section ended; ' +
        "join a fiber the section forks before Journal.stage's section returns, and put cleanup " +
        "around the stage, not inside it",
    ]);
    await run(runtime.stop);
  });

  test("invalidate in one stage then confirm in the next, while watched", async () => {
    const counter = { refreshes: 0 };
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm, "queue", "unbounded", counter));
    await run(ledger.read);
    const stop = Realm.watch(
      realm,
      (read) => read(ledger.state)._tag,
      () => undefined
    );
    const call = Effect.runFork(ledger.operations.twoWords({ gate }));
    await run(turns);
    const midway = counter.refreshes;
    release(gate);
    await run(Fiber.join(call));
    await run(turns);
    console.log("refreshes after invalidate:", midway, "after confirm:", counter.refreshes);
    console.log(
      "validity after confirm:",
      Realm.untracked(realm, (read) => read(ledger.validity.state))
    );
    stop();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a stage opened on the way out", () => {
  type Ending = "timeout" | "callerLeft" | "superseded" | "evict" | "stop";
  const endings: ReadonlyArray<Ending> = ["timeout", "callerLeft", "superseded", "evict", "stop"];
  for (const ending of endings) {
    test(`after ${ending}`, async () => {
      const { realm, runtime, failures } = host();
      const gate = open();
      const ledger = runtime.handle(
        ledgerOf(
          realm,
          ending === "superseded" ? "latest" : "queue",
          ending === "timeout" ? "50 millis" : "unbounded"
        )
      );
      const { $status } = (await run(ledger.read)).result;
      const heard: Array<string> = [];
      const unwatch = Realm.watch(
        realm,
        (read) => read($status),
        (status) => void heard.push(status)
      );
      const call = Effect.runFork(Effect.exit(ledger.operations.send({ gate })));
      await run(turns);
      const before = peek(realm, $status);
      if (ending === "timeout") await new Promise((resolve) => setTimeout(resolve, 120));
      if (ending === "callerLeft") await run(Fiber.interrupt(call));
      if (ending === "superseded") Effect.runFork(Effect.exit(ledger.operations.save({})));
      if (ending === "evict") await run(ledger.evict);
      if (ending === "stop") await run(runtime.stop);
      await run(turns);
      const after = peek(realm, $status);
      // A body still running past the ending now finishes its main path.
      release(gate);
      await run(turns);
      const finished = peek(realm, $status);
      console.log(
        `matrix ${ending}: first=${before} after ending=${after} after gate=${finished} heard=${heard.join(",")}`
      );
      unwatch();
      if (ending !== "stop") await run(runtime.stop);
      expect(failures).toEqual([]);
    });
  }
});

describe("a call superseded under latest", () => {
  test("lands its way out before the newer call starts, never over it", async () => {
    const { realm, runtime, failures } = host();
    gates.clear();
    const ledger = runtime.handle(ledgerOf(realm, "latest"));
    const { $status } = (await run(ledger.read)).result;
    const heard: Array<string> = [];
    const unwatch = Realm.watch(
      realm,
      (read) => read($status),
      (status) => void heard.push(status)
    );
    const first = Effect.runFork(ledger.operations.relabel("a"));
    await run(turns);
    const second = Effect.runFork(ledger.operations.relabel("b"));
    release(gateOf("b"));
    await run(turns);
    // The superseded body is still on its way out, so the newer one has not started.
    expect(heard).toEqual(["a sending"]);
    release(gateOf("a exit"));
    expect(await errorOf(Fiber.join(first))).toEqual({ _tag: "Interrupted", reason: "Superseded" });
    expect(await run(Fiber.join(second))).toBe(undefined);
    await run(turns);
    unwatch();
    expect(heard).toEqual(["a sending", "a unknown", "b sending", "b sent"]);
    expect(peek(realm, $status)).toBe("b sent");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a later stage", () => {
  test("reads what an earlier stage of the same call landed", async () => {
    const { realm, runtime, failures } = host();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status, $log } = (await run(ledger.read)).result;
    await run(Effect.flip(ledger.operations.withdraw({ fail: true })));
    expect(peek(realm, $log)).toEqual(["main read sending", "exit read unknown"]);
    expect(peek(realm, $status)).toBe("unknown");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reads it on the way out after a timeout", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm, "queue", "50 millis"));
    const { $status, $log } = (await run(ledger.read)).result;
    const call = Effect.runFork(Effect.exit(ledger.operations.withdraw({ gate })));
    await new Promise((resolve) => setTimeout(resolve, 120));
    await run(Fiber.join(call));
    await run(turns);
    expect(peek(realm, $log)).toEqual(["main read sending", "exit read unknown"]);
    expect(peek(realm, $status)).toBe("unknown");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("reads it on the way out after the caller left", async () => {
    const { realm, runtime, failures } = host();
    const gate = open();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status, $log } = (await run(ledger.read)).result;
    const call = Effect.runFork(Effect.exit(ledger.operations.withdraw({ gate })));
    await run(turns);
    await run(Fiber.interrupt(call));
    await run(turns);
    expect(peek(realm, $log)).toEqual(["main read sending", "exit read unknown"]);
    expect(peek(realm, $status)).toBe("unknown");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a recipe that writes the realm directly", () => {
  // A form's reset() runs its own Realm.update, so a reset inside a stage's recipe hits this.
  test("is refused by Sorus: the call fails and nothing of the stage lands", async () => {
    const { realm, runtime } = host();
    const ledger = runtime.handle(ledgerOf(realm));
    const { $status, $log } = (await run(ledger.read)).result;
    const exit = await run(Effect.exit(ledger.operations.directInRecipe()));
    expect(String(exit)).toContain("sorus: a stage recipe writes the realm");
    expect(peek(realm, $status)).toBe("idle");
    expect(peek(realm, $log)).toEqual([]);
    await run(runtime.stop);
  });
});
