// How a journal stage ends, in the shapes a second review found: a recipe's throw as a stage lands
// or replays owns the call's answer, sealed when the operation's defects are opaque, however the
// body ended; a stage opened from a finalizer its section registered is refused; a stage
// whose landing is refused drops, so nothing it shows outlives the call.
import { describe, expect, test } from "bun:test";
import { Box, Realm, Source } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";

const run = Effect.runPromise;
const secret = "private input";

type Save = (ctx: {
  readonly result: Box<number>;
  readonly realm: Realm;
}) => Generator<Effect.Effect<unknown, unknown, Scope.Scope | Frond.Journal.Journal>, void, never>;

/** A node whose result is one box at 0 and whose one operation runs `save`. */
const deskOf = (
  save: Save,
  options: { readonly timeout?: "unbounded" | "1 second"; readonly opaque?: boolean } = {}
) =>
  class Desk extends Frond.Node(
    { name: "Desk", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed(Box.make(ctx.realm, 0));
        },
        { timeout: "unbounded" }
      ),
      operations: {
        save: Frond.Operation(
          save,
          options.opaque === true
            ? { admission: "queue", timeout: options.timeout ?? "unbounded", defects: "opaque" }
            : { admission: "queue", timeout: options.timeout ?? "unbounded" }
        ),
      },
    }
  ) {};

/** A runtime whose reports are collected as text, so a search for the secret sees them. */
const watched = async (onError?: (error: unknown) => void) => {
  const reports: string[] = [];
  const realm = Realm.make({ onError: onError ?? (() => {}) });
  const runtime = await run(
    Frond.Runtime.start({
      realm,
      closeTimeout: "unbounded",
      reporters: [
        {
          name: "collect",
          receive: (report) =>
            Effect.sync(() => {
              reports.push(textOf(report));
            }),
        },
      ],
    })
  );
  return { realm, runtime, reports };
};

const textOf = (value: unknown): string =>
  String(
    JSON.stringify(value, (_key, held: unknown) => {
      if (held instanceof Error) {
        return { name: held.name, message: held.message, stack: held.stack, cause: held.cause };
      }
      if (Cause.isCause(held)) {
        return Cause.pretty(held);
      }
      return typeof held === "bigint" ? held.toString() : held;
    })
  );

describe('an operation declared with defects: "opaque"', () => {
  test("seals a recipe's throw as its stage lands", async () => {
    const { runtime, reports } = await watched();
    const Desk = deskOf(
      function* (ctx) {
        yield* Frond.Journal.stage(
          (stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (read, write) => {
                if (read(ctx.result) > 0) throw new Error(secret);
                write(ctx.result, 1);
              });
              Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
              return yield* Effect.fail("offline");
            }),
          { optimistic: true }
        );
      },
      { opaque: true }
    );
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(answer._tag === "Defect" && (answer.defect as Error).message).toBe("Desk.save crashed");
    expect(textOf(answer)).not.toContain(secret);
    expect(reports.join("\n")).not.toContain(secret);
  });

  test("seals a stopped stage's throw that owns a timed-out call", () =>
    run(
      Effect.gen(function* () {
        const ready = Deferred.makeUnsafe<void>();
        const realm = Realm.make({ onError: () => {} });
        const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "unbounded" });
        const Desk = deskOf(
          function* (ctx) {
            yield* Frond.Journal.stage(
              (stage) =>
                Effect.gen(function* () {
                  yield* Frond.Journal.update(stage, (read, write) => {
                    if (read(ctx.result) > 0) throw new Error(secret);
                    write(ctx.result, 1);
                  });
                  yield* Deferred.succeed(ready, undefined);
                  return yield* Effect.never;
                }),
              { optimistic: true }
            );
          },
          { opaque: true, timeout: "1 second" }
        );
        const desk = runtime.handle(Desk);
        const box = (yield* desk.read).result;
        const call = yield* Effect.forkChild(Effect.exit(desk.operations.save()));
        yield* Deferred.await(ready);
        Realm.update(realm, (_, write) => write(box, 2));
        yield* TestClock.adjust("1 second");
        const exit = yield* Fiber.join(call);
        yield* Effect.exit(runtime.stop);
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("Desk.save crashed");
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).not.toContain(secret);
      }).pipe(Effect.provide(TestClock.layer()))
    ));

  test("seals a throw from a stage the call's own finalizer lands", async () => {
    const { runtime, reports } = await watched();
    const Desk = deskOf(
      function* () {
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, () => {
                throw new Error(secret);
              })
            )
          )
        );
      },
      { opaque: true }
    );
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(textOf(answer)).not.toContain(secret);
    expect(reports.join("\n")).not.toContain(secret);
  });

  test("seals a defect the call's own finalizer raises", async () => {
    const { runtime, reports } = await watched();
    const Desk = deskOf(
      function* () {
        yield* Effect.addFinalizer(() => Effect.die(new Error(secret)));
      },
      { opaque: true }
    );
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(textOf(answer)).not.toContain(secret);
    expect(reports.join("\n")).not.toContain(secret);
  });
});

describe("a stage opened from a finalizer", () => {
  test("is refused under a stage whose section registered it, and lands nothing", async () => {
    const { runtime, reports } = await watched();
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(() =>
        Effect.scoped(
          Frond.Journal.stage(() =>
            Effect.addFinalizer(() =>
              Frond.Journal.stage((stage) =>
                Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
              )
            )
          )
        )
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    await run(runtime.stop);
    expect([answer._tag, Source.peek(box)]).toEqual(["Defect", 0]);
    expect(reports.join("\n")).toContain("put cleanup around the stage, not inside it");
  });

  test("around the stage goes into the stage still open, which drops it as it fails", async () => {
    const runtime = await run(Testing.start());
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(() =>
        Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.andThen(
              Effect.addFinalizer(() =>
                Frond.Journal.stage((stage) =>
                  Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
                )
              ),
              Frond.Journal.stage(() => Effect.void)
            )
          );
          return yield* Effect.fail("rollback");
        })
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    await run(runtime.stop);
    expect([answer._tag, Source.peek(box)]).toEqual(["Failure", 0]);
  });

  test("around the stage goes into the stage still open, which lands it as it succeeds", async () => {
    const runtime = await run(Testing.start());
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(() =>
        Effect.scoped(
          Effect.andThen(
            Effect.addFinalizer(() =>
              Frond.Journal.stage((stage) =>
                Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
              )
            ),
            Frond.Journal.stage(() => Effect.void)
          )
        )
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    await run(runtime.stop);
    expect([answer._tag, Source.peek(box)]).toEqual(["Success", 1]);
  });

  test("around the whole body is a root and lands", async () => {
    const runtime = await run(Testing.start());
    const Desk = deskOf(function* (ctx) {
      yield* Effect.onExit(
        Frond.Journal.stage(() => Effect.void),
        () =>
          Effect.orDie(
            Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
            )
          )
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    await run(runtime.stop);
    expect([answer._tag, Source.peek(box)]).toEqual(["Success", 1]);
  });
});

describe("a stage whose landing is refused", () => {
  test("drops, so its guess does not outlive the call", async () => {
    const runtime = await run(Testing.start());
    const ready = Deferred.makeUnsafe<void>();
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(
        (stage) =>
          Effect.gen(function* () {
            yield* Frond.Journal.update(stage, (_, write) => write(ctx.result, 1));
            yield* Effect.forkScoped(
              Frond.Journal.stage(() =>
                Effect.andThen(Deferred.succeed(ready, undefined), Effect.never)
              )
            );
            yield* Deferred.await(ready);
          }),
        { optimistic: true }
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    const shown = Source.peek(box);
    await Effect.runPromiseExit(runtime.stop);
    expect([answer._tag, shown, Source.peek(box)]).toEqual(["Defect", 0, 0]);
  });

  test("drops inside another stage, which then drops too", async () => {
    const runtime = await run(Testing.start());
    const ready = Deferred.makeUnsafe<void>();
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(
        (outer) =>
          Effect.gen(function* () {
            yield* Frond.Journal.update(outer, (_, write) => write(ctx.result, 1));
            yield* Frond.Journal.stage(() =>
              Effect.gen(function* () {
                yield* Effect.forkScoped(
                  Frond.Journal.stage(() =>
                    Effect.andThen(Deferred.succeed(ready, undefined), Effect.never)
                  )
                );
                yield* Deferred.await(ready);
              })
            );
          }),
        { optimistic: true }
      );
    });
    const desk = runtime.handle(Desk);
    const box = (await run(desk.read)).result;
    const answer = await Frond.runEffect(desk.operations.save());
    const shown = Source.peek(box);
    await Effect.runPromiseExit(runtime.stop);
    expect([answer._tag, shown, Source.peek(box)]).toEqual(["Defect", 0, 0]);
  });
});

describe("a recipe's throw as shown writes replay", () => {
  test("owns a call that timed out, from a stage its finalizer opened", () =>
    run(
      Effect.gen(function* () {
        const full = new Error("full");
        const errors: unknown[] = [];
        const ready = Deferred.makeUnsafe<void>();
        const realm = Realm.make({
          onError: (error) => {
            errors.push(error);
          },
        });
        const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "unbounded" });
        const Desk = deskOf(
          function* (ctx) {
            yield* Effect.onInterrupt(
              Effect.andThen(Deferred.succeed(ready, undefined), Effect.never),
              () =>
                Frond.Journal.stage(
                  (stage) =>
                    Effect.gen(function* () {
                      yield* Frond.Journal.update(stage, (read, write) => {
                        if (read(ctx.result) > 0) throw full;
                        write(ctx.result, 1);
                      });
                      Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
                    }),
                  { optimistic: true }
                )
            );
          },
          { timeout: "1 second" }
        );
        const call = yield* Effect.forkChild(Effect.flip(runtime.handle(Desk).operations.save()));
        yield* Deferred.await(ready);
        yield* TestClock.adjust("1 second");
        const answer = yield* Fiber.join(call);
        yield* Effect.exit(runtime.stop);
        expect(errors).toEqual([full]);
        expect(answer).toEqual({ _tag: "Defect", defect: full });
      }).pipe(Effect.provide(TestClock.layer()))
    ));

  // A stage forked into the acquire's scope outlives its call, past the golden path: the call
  // ends before the stage is asked how it ended, so its answer is the body's own, and the throw
  // reaches only the realm's `onError`.
  test("of a stage forked past its call owns the answer when it stops before it", async () => {
    const errors: unknown[] = [];
    const full = new Error("full");
    const ready = Deferred.makeUnsafe<void>();
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ box: Box<number>; scope: Scope.Scope }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return { box: Box.make(ctx.realm, 0), scope: yield* Effect.scope };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              yield* Effect.forkIn(
                Frond.Journal.stage(
                  (stage) =>
                    Effect.gen(function* () {
                      yield* Frond.Journal.update(stage, (read, write) => {
                        if (read(ctx.result.box) > 0) throw full;
                        write(ctx.result.box, 1);
                      });
                      yield* Deferred.succeed(ready, undefined);
                      return yield* Effect.never;
                    }),
                  { optimistic: true }
                ),
                ctx.result.scope
              );
              yield* Deferred.await(ready);
              Realm.update(ctx.realm, (_, write) => write(ctx.result.box, 2));
              return yield* Effect.fail("offline");
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(errors).toEqual([full]);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
  });

  test("of a stage forked past its call cannot come after the answer: the call dropped it", async () => {
    const errors: unknown[] = [];
    const full = new Error("full");
    const ready = Deferred.makeUnsafe<void>();
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    class Desk extends Frond.Node(
      {
        name: "Desk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ box: Box<number>; scope: Scope.Scope }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return { box: Box.make(ctx.realm, 0), scope: yield* Effect.scope };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* (ctx) {
              yield* Effect.forkIn(
                Frond.Journal.stage(
                  (stage) =>
                    Effect.gen(function* () {
                      yield* Frond.Journal.update(stage, (read, write) => {
                        if (read(ctx.result.box) > 0) throw full;
                        write(ctx.result.box, 1);
                      });
                      yield* Deferred.succeed(ready, undefined);
                      return yield* Effect.never;
                    }),
                  { optimistic: true }
                ),
                ctx.result.scope
              );
              yield* Deferred.await(ready);
              return yield* Effect.fail("offline");
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    const answer = await Frond.runEffect(desk.operations.save());
    const { box } = (await run(desk.read)).result;
    Realm.update(realm, (_, write) => write(box, 2));
    await Effect.runPromiseExit(runtime.stop);
    expect(errors).toEqual([]);
    expect(answer).toEqual({ _tag: "Failure", error: "offline" });
    expect(Source.peek(box)).toBe(2);
  });
});

describe("a recipe's throw, in the shapes a third review found", () => {
  test("of a stage a scoped fiber holds owns the answer though the body succeeded", async () => {
    const errors: Array<unknown> = [];
    const full = new Error("full");
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    const Desk = deskOf(function* (ctx) {
      const ready = Deferred.makeUnsafe<void>();
      yield* Effect.forkScoped(
        Frond.Journal.stage(
          (stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (read, write) => {
                if (read(ctx.result) > 0) throw full;
                write(ctx.result, 1);
              });
              yield* Deferred.succeed(ready, undefined);
              return yield* Effect.never;
            }),
          { optimistic: true }
        )
      );
      yield* Deferred.await(ready);
      Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(errors).toEqual([full]);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
  });

  test("of a hidden stage as it lands reaches the caller, not onError", async () => {
    const errors: Array<unknown> = [];
    const full = new Error("full");
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage((stage) =>
        Effect.gen(function* () {
          yield* Frond.Journal.update(stage, (read, write) => {
            if (read(ctx.result) > 0) throw full;
            write(ctx.result, 1);
          });
          Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
        })
      );
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
    expect(errors).toEqual([]);
  });

  test("of a nested stage a finalizer lands owns the answer", async () => {
    const errors: Array<unknown> = [];
    const full = new Error("full");
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    const Desk = deskOf(function* (ctx) {
      yield* Effect.addFinalizer(() =>
        Frond.Journal.stage(() =>
          Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (read, write) => {
                if (read(ctx.result) > 0) throw full;
                write(ctx.result, 1);
              });
              Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
            })
          )
        )
      );
      return yield* Effect.fail("offline");
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
  });

  test("of a stage a child fiber holds owns the answer as the body fails", async () => {
    const errors: Array<unknown> = [];
    const full = new Error("full");
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    const Desk = deskOf(function* (ctx) {
      const ready = Deferred.makeUnsafe<void>();
      yield* Effect.forkChild(
        Frond.Journal.stage(
          (stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (read, write) => {
                if (read(ctx.result) > 0) throw full;
                write(ctx.result, 1);
              });
              yield* Deferred.succeed(ready, undefined);
              return yield* Effect.never;
            }),
          { optimistic: true }
        )
      );
      yield* Deferred.await(ready);
      Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
      return yield* Effect.fail("offline");
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(errors).toEqual([full]);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
  });

  test("owns the answer before a refused landing over a forked stage", async () => {
    const errors: Array<unknown> = [];
    const full = new Error("full");
    const realm = Realm.make({
      onError: (error) => {
        errors.push(error);
      },
    });
    const runtime = await run(Frond.Runtime.start({ realm, closeTimeout: "unbounded" }));
    const Desk = deskOf(function* (ctx) {
      const ready = Deferred.makeUnsafe<void>();
      yield* Frond.Journal.stage(
        (stage) =>
          Effect.gen(function* () {
            yield* Frond.Journal.update(stage, (read, write) => {
              if (read(ctx.result) > 0) throw full;
              write(ctx.result, 1);
            });
            yield* Effect.forkScoped(
              Frond.Journal.stage(() =>
                Effect.andThen(Deferred.succeed(ready, undefined), Effect.never)
              )
            );
            yield* Deferred.await(ready);
            Realm.update(ctx.realm, (_, write) => write(ctx.result, 2));
          }),
        { optimistic: true }
      );
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(errors).toEqual([full]);
    expect(answer).toEqual({ _tag: "Defect", defect: full });
  });
});

describe("a section that waits on several effects at once", () => {
  const landed = async (Desk: ReturnType<typeof deskOf>) => {
    const runtime = await run(Testing.start());
    const desk = runtime.handle(Desk);
    const answer = await Frond.runEffect(desk.operations.save());
    const box = (await run(desk.read)).result;
    const value = Source.peek(box);
    await Effect.runPromiseExit(runtime.stop);
    return [answer._tag, value];
  };

  test("lands a write made inside a timeout that finished in time", async () => {
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(
        (stage) =>
          Effect.timeout(
            Effect.andThen(
              Effect.sleep("1 millis"),
              Frond.Journal.update(stage, (_, write) => write(ctx.result, 1))
            ),
            "1 second"
          ),
        { optimistic: true }
      );
    });
    expect(await landed(Desk)).toEqual(["Success", 1]);
  });

  test("drops what it showed when the timeout runs out", async () => {
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage(
        (stage) =>
          Effect.andThen(
            Frond.Journal.update(stage, (_, write) => write(ctx.result, 1)),
            Effect.timeout(Effect.never, "5 millis")
          ),
        { optimistic: true }
      );
    });
    expect(await landed(Desk)).toEqual(["Failure", 0]);
  });

  test("lands the writes of a concurrent Effect.all and of a race's winner", async () => {
    const add = (stage: Frond.Journal.Stage, box: Box<number>, by: number) =>
      Frond.Journal.update(stage, (read, write) => write(box, read(box) + by));
    const Desk = deskOf(function* (ctx) {
      yield* Frond.Journal.stage((stage) =>
        Effect.andThen(
          Effect.all(
            [
              Effect.andThen(Effect.sleep("2 millis"), add(stage, ctx.result, 1)),
              add(stage, ctx.result, 2),
            ],
            { concurrency: "unbounded" }
          ),
          Effect.race(
            Effect.andThen(Effect.sleep("1 millis"), add(stage, ctx.result, 4)),
            Effect.never
          )
        )
      );
    });
    expect(await landed(Desk)).toEqual(["Success", 7]);
  });
});

describe("a throw the body can answer itself", () => {
  test("from a recipe's first run in an opaque body is the body's to catch", async () => {
    class OutOfStock extends Error {}
    const runtime = await run(Testing.start());
    const Desk = deskOf(
      function* (ctx) {
        yield* Effect.catchCauseIf(
          Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              if (read(ctx.result) === 0) throw new OutOfStock();
              write(ctx.result, read(ctx.result) - 1);
            })
          ),
          (cause) => Cause.squash(cause) instanceof OutOfStock,
          () => Effect.fail("sold out")
        );
      },
      { opaque: true }
    );
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(answer).toEqual({ _tag: "Failure", error: "sold out" });
  });

  test("Sorus refusing a finalizer's landing leaves the body's failure as the answer", async () => {
    const runtime = await run(Testing.start());
    const ready = Deferred.makeUnsafe<void>();
    const Desk = deskOf(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.scoped(
          Frond.Journal.stage(() =>
            Effect.gen(function* () {
              yield* Effect.forkScoped(
                Frond.Journal.stage(() =>
                  Effect.andThen(Deferred.succeed(ready, undefined), Effect.never)
                )
              );
              yield* Deferred.await(ready);
            })
          )
        )
      );
      return yield* Effect.fail("offline");
    });
    const answer = await Frond.runEffect(runtime.handle(Desk).operations.save());
    await Effect.runPromiseExit(runtime.stop);
    expect(answer).toEqual({ _tag: "Failure", error: "offline" });
  });
});
