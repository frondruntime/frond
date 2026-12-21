import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

const phaseOf = (realm: Realm, state: Computed<Frond.State<unknown>>): string =>
  Realm.untracked(realm, (read) => read(state)._tag);

class Refused {
  readonly _tag = "Refused";
}

/** A session and a profile that depends on it, as a sign-out meets them. */
const signedIn = (realm: Realm) => {
  class Session extends Frond.Node(
    {
      name: "Session",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ user: Box<string> }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ user: Box.make(realm, "ann") });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        expire: Frond.Operation(
          function* (ctx) {
            Realm.update(realm, (_read, write) => {
              write(ctx.result.user, "nobody");
            });
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  class Profile extends Frond.Node(
    {
      name: "Profile",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ name: Box<string> }>(),
      dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          return yield* Effect.succeed({ name: ctx.dependencies.session.result.user });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  return { Session, Profile };
};

describe("a workflow", () => {
  test("its program runs over the handles of the runtime it is handed, and answers its value", async () => {
    const { realm, runtime, failures } = host();
    const { Session, Profile } = signedIn(realm);
    await run(runtime.handle(Profile).read);
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) =>
        Effect.gen(function* () {
          const session = current.handle(Session);
          yield* session.operations.expire();
          yield* session.evict;
          return "signed out";
        }),
      recover: () => Effect.void,
    });

    expect(await run(runtime.workflow(SignOut))).toBe("signed out");
    expect(phaseOf(realm, runtime.handle(Profile).state)).toBe("Idle");
    expect(phaseOf(realm, runtime.handle(Session).state)).toBe("Idle");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a caller that leaves ends only its own wait: the run goes on to its end", async () => {
    const { realm, runtime, failures } = host();
    const { Session, Profile } = signedIn(realm);
    await run(runtime.handle(Profile).read);
    const between = open();
    const reached = open();
    let recovered = false;
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) =>
        Effect.gen(function* () {
          const session = current.handle(Session);
          yield* session.operations.expire();
          release(reached);
          yield* Deferred.await(between);
          yield* session.evict;
        }),
      recover: () =>
        Effect.sync(() => {
          recovered = true;
        }),
    });

    const caller = Effect.runFork(runtime.workflow(SignOut));
    await run(Deferred.await(reached));
    await run(Fiber.interrupt(caller));
    release(between);
    await run(turns);

    expect(phaseOf(realm, runtime.handle(Profile).state)).toBe("Idle");
    expect(recovered).toBe(false);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a run of the same definition joins the run in flight, and its program runs once", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let runs = 0;
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: () =>
        Effect.gen(function* () {
          runs += 1;
          yield* Deferred.await(gate);
          return runs;
        }),
      recover: () => Effect.void,
    });

    const first = Effect.runFork(runtime.workflow(SignOut));
    await run(turns);
    const second = Effect.runFork(runtime.workflow(SignOut));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe(1);
    expect(await run(Fiber.join(second))).toBe(1);
    expect(runs).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("runs of other names queue: one program at a time, in the order they were started", async () => {
    const { runtime, failures } = host();
    const gates = { A: open(), B: open(), C: open() };
    const order: Array<string> = [];
    const named = (name: "A" | "B" | "C") =>
      Frond.Workflow.define({
        name,
        program: () =>
          Effect.gen(function* () {
            order.push(`${name} start`);
            yield* Deferred.await(gates[name]);
            order.push(`${name} end`);
            return name;
          }),
        recover: () => Effect.void,
      });
    const [A, B, C] = [named("A"), named("B"), named("C")];

    const runs = [A, B, C].map((each) => Effect.runFork(runtime.workflow(each)));
    await run(turns);
    expect(order).toEqual(["A start"]);
    release(gates.C);
    release(gates.B);
    await run(turns);
    expect(order).toEqual(["A start"]);
    release(gates.A);

    expect(await run(Effect.forEach(runs, Fiber.join))).toEqual(["A", "B", "C"]);
    expect(order).toEqual(["A start", "A end", "B start", "B end", "C start", "C end"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a run of a definition already queued joins the queued run", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let refreshes = 0;
    const Hold = Frond.Workflow.define({
      name: "Hold",
      program: () => Deferred.await(gate),
      recover: () => Effect.void,
    });
    const Refresh = Frond.Workflow.define({
      name: "Refresh",
      program: () =>
        Effect.sync(() => {
          refreshes += 1;
          return refreshes;
        }),
      recover: () => Effect.void,
    });

    const holding = Effect.runFork(runtime.workflow(Hold));
    await run(turns);
    const first = Effect.runFork(runtime.workflow(Refresh));
    const second = Effect.runFork(runtime.workflow(Refresh));
    await run(turns);
    release(gate);

    await run(Fiber.join(holding));
    expect(await run(Fiber.join(first))).toBe(1);
    expect(await run(Fiber.join(second))).toBe(1);
    expect(refreshes).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("two definitions that share a name run apart, each answering its own program's value", async () => {
    const { runtime, failures } = host();
    const gate = open();
    const Count = Frond.Workflow.define({
      name: "Sync",
      program: () => Effect.as(Deferred.await(gate), 7),
      recover: () => Effect.void,
    });
    const Label = Frond.Workflow.define({
      name: "Sync",
      program: () => Effect.succeed("seven"),
      recover: () => Effect.void,
    });

    const counting = Effect.runFork(runtime.workflow(Count));
    await run(turns);
    const labeling = Effect.runFork(runtime.workflow(Label));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(counting))).toBe(7);
    expect(await run(Fiber.join(labeling))).toBe("seven");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("recover is handed the cause after a failure, and the run answers the program's failure", async () => {
    const { realm, runtime, failures } = host();
    const { Session, Profile } = signedIn(realm);
    await run(runtime.handle(Profile).read);
    const seen: Array<unknown> = [];
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) =>
        Effect.gen(function* () {
          yield* current.handle(Session).operations.expire();
          return yield* Effect.fail({ _tag: "Failed" as const, failure: new Refused() });
        }),
      recover: (cause, current) =>
        Effect.gen(function* () {
          seen.push(Cause.squash(cause));
          yield* current.handle(Session).evict;
        }),
    });

    const error = await errorOf(runtime.workflow(SignOut));
    expect(error).toEqual({ _tag: "Failed", failure: new Refused() });
    expect(seen).toEqual([{ _tag: "Failed", failure: new Refused() }]);
    expect(phaseOf(realm, runtime.handle(Profile).state)).toBe("Idle");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("recover runs after a defect, and the run answers the defect", async () => {
    const { runtime, failures } = host();
    let recovered = 0;
    const Dies = Frond.Workflow.define({
      name: "Dies",
      program: () => Effect.die("program defect"),
      recover: (cause) =>
        Effect.sync(() => {
          expect(Cause.hasDies(cause)).toBe(true);
          recovered += 1;
        }),
    });

    expect(await errorOf(runtime.workflow(Dies))).toEqual({
      _tag: "Defect",
      defect: "program defect",
    });
    expect(recovered).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a program that interrupts itself is answered as a defect holding the cause", async () => {
    const { runtime, failures } = host();
    let recovered = 0;
    const Quits = Frond.Workflow.define({
      name: "Quits",
      program: () => Effect.interrupt,
      recover: () =>
        Effect.sync(() => {
          recovered += 1;
        }),
    });

    const error = await errorOf(runtime.workflow(Quits));
    expect(error._tag).toBe("Defect");
    expect(Cause.isCause((error as { readonly defect: unknown }).defect)).toBe(true);
    expect(recovered).toBe(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("recover does not run after a program that succeeded", async () => {
    const { runtime, failures } = host();
    let recovered = 0;
    const Fine = Frond.Workflow.define({
      name: "Fine",
      program: () => Effect.succeed(1),
      recover: () =>
        Effect.sync(() => {
          recovered += 1;
        }),
    });

    expect(await run(runtime.workflow(Fine))).toBe(1);
    expect(recovered).toBe(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a recover that fails is dropped: the run answers the program's failure", async () => {
    const { runtime, failures } = host();
    const Fails = Frond.Workflow.define({
      name: "Fails",
      program: () => Effect.fail({ _tag: "Failed" as const, failure: new Refused() }),
      recover: () => Effect.fail("recover failed"),
    });

    expect(await errorOf(runtime.workflow(Fails))).toEqual({
      _tag: "Failed",
      failure: new Refused(),
    });
    const Next = Frond.Workflow.define({
      name: "Next",
      program: () => Effect.succeed("next"),
      recover: () => Effect.void,
    });
    expect(await run(runtime.workflow(Next))).toBe("next");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("stop interrupts the run with no recover, waits for it, and answers its callers Stopped", async () => {
    const { runtime, failures } = host();
    const started = open();
    let recovered = false;
    let cleaned = false;
    let queuedRan = false;
    const Hangs = Frond.Workflow.define({
      name: "Hangs",
      program: () =>
        Effect.ensuring(
          Effect.andThen(
            Effect.sync(() => release(started)),
            Effect.never
          ),
          Effect.sync(() => {
            cleaned = true;
          })
        ),
      recover: () =>
        Effect.sync(() => {
          recovered = true;
        }),
    });
    const Queued = Frond.Workflow.define({
      name: "Queued",
      program: () =>
        Effect.sync(() => {
          queuedRan = true;
        }),
      recover: () => Effect.void,
    });

    const hanging = Effect.runFork(runtime.workflow(Hangs));
    const queued = Effect.runFork(runtime.workflow(Queued));
    await run(Deferred.await(started));
    await run(runtime.stop);
    expect(cleaned).toBe(true);

    expect<unknown>(await run(Fiber.await(hanging))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect<unknown>(await run(Fiber.await(queued))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect(recovered).toBe(false);
    expect(queuedRan).toBe(false);
    expect(failures).toEqual([]);
  });

  test("a caller stop answers reads a node after it, which starts no acquire stop leaves held", async () => {
    const { runtime } = host();
    const log: Array<string> = [];
    class Resource extends Frond.Node(
      { name: "Resource", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            log.push("acquired");
            yield* Effect.addFinalizer(() => Effect.sync(() => log.push("released")));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const inside = open();
    const Wait = Frond.Workflow.define({
      name: "Wait",
      program: () => Effect.andThen(Deferred.succeed(inside, undefined), Effect.never),
      recover: () => Effect.void,
    });
    const caller = Effect.runFork(
      Effect.gen(function* () {
        yield* Effect.exit(runtime.workflow(Wait));
        const read = yield* Effect.exit(runtime.handle(Resource).read);
        log.push(Exit.isSuccess(read) ? "read" : "refused");
      })
    );
    await run(Deferred.await(inside));
    await run(runtime.stop);
    await run(Fiber.await(caller));
    await run(turns);
    expect(log).toEqual(["refused"]);
  });

  test("a caller stop answers starts a workflow after it, whose program never runs", async () => {
    const { runtime } = host();
    let ran = false;
    const inside = open();
    const Wait = Frond.Workflow.define({
      name: "Wait",
      program: () => Effect.andThen(Deferred.succeed(inside, undefined), Effect.never),
      recover: () => Effect.void,
    });
    const Next = Frond.Workflow.define({
      name: "Next",
      program: () =>
        Effect.sync(() => {
          ran = true;
        }),
      recover: () => Effect.void,
    });
    const caller = Effect.runFork(
      Effect.gen(function* () {
        yield* Effect.exit(runtime.workflow(Wait));
        return yield* Effect.exit(runtime.workflow(Next));
      })
    );
    await run(Deferred.await(inside));
    await run(runtime.stop);
    expect<unknown>(await run(Fiber.join(caller))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect(ran).toBe(false);
  });

  test("a run started after stop began answers Stopped, and its program never runs", async () => {
    const { runtime, failures } = host();
    let ran = false;
    const Late = Frond.Workflow.define({
      name: "Late",
      program: () =>
        Effect.sync(() => {
          ran = true;
        }),
      recover: () => Effect.void,
    });
    await run(runtime.stop);

    expect(await errorOf(runtime.workflow(Late))).toEqual({
      _tag: "Interrupted",
      reason: "Stopped",
    });
    expect(ran).toBe(false);
    expect(failures).toEqual([]);
  });

  test("a run started inside a run is a defect that names the mistake", async () => {
    const { runtime, failures } = host();
    const Inner = Frond.Workflow.define({
      name: "Inner",
      program: () => Effect.succeed("inner"),
      recover: () => Effect.void,
    });
    const Outer = Frond.Workflow.define({
      name: "Outer",
      program: (current) => current.workflow(Inner),
      recover: () => Effect.void,
    });

    const error = await errorOf(runtime.workflow(Outer));
    expect(error._tag).toBe("Defect");
    expect(String((error as { readonly defect: unknown }).defect)).toContain(
      "workflow Inner was started inside workflow Outer"
    );
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a run in another runtime from inside a run is not nested", async () => {
    const outerHost = host();
    const innerHost = host();
    const Inner = Frond.Workflow.define({
      name: "Inner",
      program: () => Effect.succeed("inner"),
      recover: () => Effect.void,
    });
    const Outer = Frond.Workflow.define({
      name: "Outer",
      program: () => innerHost.runtime.workflow(Inner),
      recover: () => Effect.void,
    });

    expect(await run(outerHost.runtime.workflow(Outer))).toBe("inner");
    await run(outerHost.runtime.stop);
    await run(innerHost.runtime.stop);
    expect([...outerHost.failures, ...innerHost.failures]).toEqual([]);
  });

  test("the promise face answers an Outcome, and an aborted signal ends only the wait", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let ended = false;
    const Slow = Frond.Workflow.define({
      name: "Slow",
      program: () =>
        Effect.andThen(
          Deferred.await(gate),
          Effect.sync(() => {
            ended = true;
            return "done";
          })
        ),
      recover: () => Effect.void,
    });

    const controller = new AbortController();
    const waiting = Frond.runEffect(runtime.workflow(Slow), { signal: controller.signal });
    await run(turns);
    controller.abort();
    expect(await waiting).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    release(gate);
    expect(await Frond.runEffect(runtime.workflow(Slow))).toEqual({
      _tag: "Success",
      value: "done",
    });
    expect(ended).toBe(true);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("emits WorkflowStarted and WorkflowEnded with the name, the end, and recover's end", async () => {
    const { runtime, failures } = host();
    const recording = Effect.runSync(
      Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
    );
    const Fine = Frond.Workflow.define({
      name: "Fine",
      program: () => Effect.succeed(1),
      recover: () => Effect.void,
    });
    const Fails = Frond.Workflow.define({
      name: "Fails",
      program: () => Effect.fail({ _tag: "Failed" as const, failure: new Refused() }),
      recover: () => Effect.fail("recover failed"),
    });
    await run(runtime.workflow(Fine));
    await run(Effect.exit(runtime.workflow(Fails)));
    await run(runtime.stop);

    const events = await run(Fiber.join(recording));
    expect(events).toMatchObject([
      { _tag: "WorkflowStarted", seq: 1, workflow: "Fine", run: 1 },
      {
        _tag: "WorkflowEnded",
        seq: 2,
        workflow: "Fine",
        run: 1,
        end: "Success",
        recover: "NotRun",
      },
      { _tag: "WorkflowStarted", seq: 3, workflow: "Fails", run: 2 },
      {
        _tag: "WorkflowEnded",
        seq: 4,
        workflow: "Fails",
        run: 2,
        end: "Failure",
        recover: "Failure",
      },
    ]);
    expect(failures).toEqual([]);
  });

  test("a run whose program and recover die ends as Defect on both", async () => {
    const { runtime, failures } = host();
    const recording = Effect.runSync(
      Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
    );
    const Dies = Frond.Workflow.define({
      name: "Dies",
      program: () => Effect.die("program defect"),
      recover: () => Effect.die("recover defect"),
    });
    await run(Effect.exit(runtime.workflow(Dies)));
    await run(runtime.stop);

    const events = await run(Fiber.join(recording));
    expect(events).toMatchObject([
      { _tag: "WorkflowStarted", workflow: "Dies", run: 1 },
      { _tag: "WorkflowEnded", workflow: "Dies", run: 1, end: "Defect", recover: "Defect" },
    ]);
    expect(failures).toEqual([]);
  });

  test("a test runtime runs workflows", async () => {
    const runtime = await run(Testing.start());
    const Fine = Frond.Workflow.define({
      name: "Fine",
      program: () => Effect.succeed("fine"),
      recover: () => Effect.void,
    });
    expect(await run(runtime.workflow(Fine))).toBe("fine");
    await run(runtime.stop);
  });

  test("the run's failure is typed by the failures the program's handles answer", () => {
    const realm = host().realm;
    const { Session } = signedIn(realm);
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: (current) => current.handle(Session).operations.expire(),
      recover: () => Effect.void,
    });
    const typed: Effect.Effect<
      void,
      Frond.ReadError<Frond.NodeConstructionFailed>
    > = host().runtime.workflow(SignOut);
    expect(typed).toBeDefined();
    // A program that cannot fail still runs in a runtime that can stop, or die in it.
    const Fine = Frond.Workflow.define({
      name: "Fine",
      program: () => Effect.succeed(1),
      recover: () => Effect.void,
    });
    const fineRun = host().runtime.workflow(Fine);
    type FineError = Effect.Error<typeof fineRun>;
    const stopped: Extract<FineError, { readonly _tag: "Interrupted" }>["reason"] = "Stopped";
    const died: FineError["_tag"] = "Defect";
    expect([Fine.name, stopped, died]).toEqual(["Fine", "Stopped", "Defect"]);
    Frond.Workflow.define({
      name: "Bad",
      // @ts-expect-error a program fails only with a `ReadError`, as every call does
      // @effect-diagnostics-next-line missingEffectError:off
      program: () => Effect.fail("bad"),
      recover: () => Effect.void,
    });
  });
});

describe("a workflow with an input", () => {
  test("its program and its recover are each handed the input the run was started with", async () => {
    const { runtime, failures } = host();
    const handed: Array<unknown> = [];
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, name: { readonly user: string }) =>
        Effect.gen(function* () {
          handed.push(name);
          return yield* Effect.fail({ _tag: "Failed" as const, failure: new Refused() });
        }),
      recover: (_cause, _runtime, name) =>
        Effect.sync(() => {
          handed.push(name);
        }),
    });

    const exit = await run(Effect.exit(runtime.workflow(SignIn, { user: "ann" })));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(handed).toEqual([{ user: "ann" }, { user: "ann" }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("two runs of one definition with equal input join: the program runs once", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let runs = 0;
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, name: { readonly user: string }) =>
        Effect.gen(function* () {
          runs += 1;
          yield* Deferred.await(gate);
          return `${name.user} ${runs}`;
        }),
      recover: () => Effect.void,
    });

    // Two objects that hold the same data: equal input, as an operation's join compares it.
    const first = Effect.runFork(runtime.workflow(SignIn, { user: "ann" }));
    await run(turns);
    const second = Effect.runFork(runtime.workflow(SignIn, { user: "ann" }));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe("ann 1");
    expect(await run(Fiber.join(second))).toBe("ann 1");
    expect(runs).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("two template string arrays with equal strings and other raw text do not join", async () => {
    const { runtime, failures } = host();
    const gate = open();
    const handed: Array<ReadonlyArray<string>> = [];
    const Greet = Frond.Workflow.define({
      name: "Greet",
      program: (_runtime, strings: TemplateStringsArray) =>
        Effect.gen(function* () {
          handed.push(strings.raw);
          yield* Deferred.await(gate);
          return strings.raw[0];
        }),
      recover: () => Effect.void,
    });
    const tag = (strings: TemplateStringsArray): TemplateStringsArray => strings;
    // `\x41` and `A` cook to one string, so only `raw` tells the two apart.
    const escaped = tag`\x41`;
    const plain = tag`A`;

    const first = Effect.runFork(runtime.workflow(Greet, escaped));
    await run(turns);
    const second = Effect.runFork(runtime.workflow(Greet, plain));
    await run(turns);
    release(gate);

    expect(await run(Fiber.join(first))).toBe("\\x41");
    expect(await run(Fiber.join(second))).toBe("A");
    expect(handed).toEqual([["\\x41"], ["A"]]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("runs of one definition with other inputs queue, in the order asked, each with its own value", async () => {
    const { runtime, failures } = host();
    const gate = open();
    const order: Array<string> = [];
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, user: string) =>
        Effect.gen(function* () {
          order.push(`${user} start`);
          yield* Deferred.await(gate);
          order.push(`${user} end`);
          return user;
        }),
      recover: () => Effect.void,
    });

    const a = Effect.runFork(runtime.workflow(SignIn, "a"));
    const b = Effect.runFork(runtime.workflow(SignIn, "b"));
    await run(turns);
    expect(order).toEqual(["a start"]);
    release(gate);

    expect(await run(Fiber.join(a))).toBe("a");
    expect(await run(Fiber.join(b))).toBe("b");
    expect(order).toEqual(["a start", "a end", "b start", "b end"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("stop interrupts a queued run with an input: its caller answers Stopped, and recover does not run", async () => {
    const { runtime, failures } = host();
    const started = open();
    let recovered = false;
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, user: string) =>
        user === "a"
          ? Effect.andThen(
              Effect.sync(() => release(started)),
              Effect.never
            )
          : Effect.void,
      recover: () =>
        Effect.sync(() => {
          recovered = true;
        }),
    });

    const hanging = Effect.runFork(runtime.workflow(SignIn, "a"));
    const queued = Effect.runFork(runtime.workflow(SignIn, "b"));
    await run(Deferred.await(started));
    await run(runtime.stop);

    expect<unknown>(await run(Fiber.await(hanging))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect<unknown>(await run(Fiber.await(queued))).toEqual(
      Exit.fail({ _tag: "Interrupted", reason: "Stopped" })
    );
    expect(recovered).toBe(false);
    expect(failures).toEqual([]);
  });

  test("the input is taken when the workflow is called, so a later write to it changes nothing", async () => {
    const { runtime, failures } = host();
    const handed: Array<unknown> = [];
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, name: { user: string }) =>
        Effect.sync(() => {
          handed.push(name);
        }),
      recover: () => Effect.void,
    });

    const name = { user: "ann" };
    const signingIn = runtime.workflow(SignIn, name);
    name.user = "bob";
    await run(signingIn);
    expect(handed).toEqual([{ user: "ann" }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a workflow with an input requires it, and one without refuses one", () => {
    const { runtime } = host();
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, user: string) => Effect.succeed(user),
      recover: () => Effect.void,
    });
    const SignOut = Frond.Workflow.define({
      name: "SignOut",
      program: () => Effect.void,
      recover: () => Effect.void,
    });
    const typed: Effect.Effect<string, Frond.ReadError<never>> = runtime.workflow(SignIn, "ann");
    // @ts-expect-error a workflow with an input is run with it
    const missing = runtime.workflow(SignIn);
    // @ts-expect-error a workflow with no input takes none
    const extra = runtime.workflow(SignOut, 1);
    // @ts-expect-error the input is the program's type
    const wrong = runtime.workflow(SignIn, 1);
    expect([typed, missing, extra, wrong].length).toBe(4);
  });

  test("a run's events carry its name, never its input", async () => {
    const { runtime, failures } = host();
    const seen: Array<Frond.RuntimeEvent> = [];
    const reading = Effect.runFork(
      Stream.runForEach(runtime.events, (event) => Effect.sync(() => seen.push(event)))
    );
    await run(turns);
    const SignIn = Frond.Workflow.define({
      name: "SignIn",
      program: (_runtime, _secret: string) => Effect.void,
      recover: () => Effect.void,
    });
    await run(runtime.workflow(SignIn, "hunter2"));
    await run(turns);
    await run(Fiber.interrupt(reading));
    expect(seen.map((event) => event._tag)).toEqual(["WorkflowStarted", "WorkflowEnded"]);
    expect(JSON.stringify(seen)).not.toContain("hunter2");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a finished run", () => {
  test("holds nothing of its result once every caller was answered", async () => {
    const { runtime, failures } = host();
    let finalized = 0;
    const registry = new FinalizationRegistry<string>(() => {
      finalized += 1;
    });
    const big = Frond.Workflow.define({
      name: "big",
      program: () =>
        Effect.sync(() => {
          const result = { rows: Array.from({ length: 1000 }, (_, index) => index) };
          registry.register(result, "result");
          return result;
        }),
      recover: () => Effect.void,
    });
    expect((await run(runtime.workflow(big))).rows.length).toBe(1000);
    for (let round = 0; round < 20 && finalized === 0; round += 1) {
      await run(turns);
      await new Promise((resolve) => setTimeout(resolve, 1));
      Bun.gc(true);
    }

    expect(finalized).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});
