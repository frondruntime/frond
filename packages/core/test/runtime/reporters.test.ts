// Report delivery: each `report`-class report reaches every reporter in `RuntimeOptions` once,
// for a live body, a close and a workflow as for an acquire, a call or a refresh; a reporter reads
// its own queue in a fiber of its own, as a sink does, and its failure is dropped where it is read.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Data, Effect, Fiber } from "effect";
import { Frond } from "../../src/index";
import { errorOf, run, turns } from "./runtimeTestFixtures";

class Busy extends Data.TaggedError("Busy")<{ readonly retryIn: number }> {}

/** A runtime whose reporter collects what it receives. */
const reported = async (more: ReadonlyArray<Frond.Reporter> = []) => {
  const received: Array<Frond.Report> = [];
  const realm = Realm.make();
  const runtime = await run(
    Frond.Runtime.start({
      closeTimeout: "unbounded",
      realm,
      reporters: [
        {
          name: "collect",
          receive: (report) =>
            Effect.sync(() => {
              received.push(report);
            }),
        },
        ...more,
      ],
    })
  );
  return { realm, runtime, received };
};

class Ledger extends Frond.Node(
  {
    name: "Ledger",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("ledger");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      poll: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Busy({ retryIn: 1 }), {
            Busy: { recovery: "retry", report: "report" },
          });
        },
        { timeout: "unbounded", admission: "join" }
      ),
      wait: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Busy({ retryIn: 1 }), {
            Busy: { recovery: "retry", report: "expected" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      hush: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Busy({ retryIn: 1 }), {
            Busy: { recovery: "retry", report: "silent" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

describe("a reporter", () => {
  test("receives each reported failure once, and no expected or silent one", async () => {
    const { runtime, received } = await reported();
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    const [left, right] = await run(
      Effect.all([Effect.flip(ledger.operations.poll()), Effect.flip(ledger.operations.poll())], {
        concurrency: "unbounded",
      })
    );
    await errorOf(ledger.operations.wait());
    await errorOf(ledger.operations.hush());
    await run(turns);
    expect(received).toEqual([Frond.Report.from(left) as Frond.Report]);
    expect(Frond.Report.from(right)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("that asks for expected reports receives them beside reported ones, and no silent one", async () => {
    const development: Array<Frond.Report> = [];
    const { runtime, received } = await reported([
      {
        name: "development",
        expected: true,
        receive: (report) =>
          Effect.sync(() => {
            development.push(report);
          }),
      },
    ]);
    const ledger = runtime.handle(Ledger);
    await run(ledger.read);
    const reportedOne = await errorOf(ledger.operations.poll());
    const expectedOne = await errorOf(ledger.operations.wait());
    await errorOf(ledger.operations.hush());
    await run(turns);
    expect(received).toEqual([Frond.Report.from(reportedOne) as Frond.Report]);
    expect(development).toEqual([
      Frond.Report.from(reportedOne) as Frond.Report,
      Frond.Report.from(expectedOne) as Frond.Report,
    ]);
    expect(development.map((report) => report.report)).toEqual(["report", "expected"]);
    await run(runtime.stop);
  });

  test("receives a dependency's failure once, though its dependent met it too", async () => {
    const { runtime, received } = await reported();
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* new Busy({ retryIn: 3 });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("profile");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await errorOf(runtime.handle(Profile).read);
    await run(turns);
    expect(received.map((report) => report.node?.name)).toEqual(["Session"]);
    expect(Frond.Report.from(error)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("receives a live body's defect and a finalizer's, with their work's kind", async () => {
    const { runtime, received } = await reported();
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.die(new Error("socket left open")));
            return "ticker";
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(new Error("tick failed"));
        }),
      }
    ) {}
    await run(runtime.handle(Ticker).read);
    await run(turns);
    await run(runtime.handle(Ticker).evict);
    await run(turns);
    expect(
      received.map((report) => ({
        code: report.code,
        kind: report.work.kind,
        run: report.work.run,
        node: report.node,
        message: report.cause[0]?.message,
        fingerprint: report.fingerprint,
      }))
    ).toEqual([
      {
        code: "frond/defect",
        kind: "live",
        run: 1,
        node: { name: "Ticker", incarnation: 1 },
        message: "tick failed",
        fingerprint: "frond/defect|Ticker|live",
      },
      {
        code: "frond/defect",
        kind: "close",
        run: null,
        node: { name: "Ticker", incarnation: 1 },
        message: "socket left open",
        fingerprint: "frond/defect|Ticker|close",
      },
    ]);
    await run(runtime.stop);
  });

  test("receives a workflow program's own defect and its recover's failure", async () => {
    const { runtime, received } = await reported();
    const SignOut = Frond.Workflow.define({
      name: "signOut",
      program: () => Effect.die(new Error("half signed out")),
      recover: () => Effect.fail(new Busy({ retryIn: 9 })),
    });
    const outcome = await Frond.runEffect(runtime.workflow(SignOut));
    await run(turns);
    expect(
      received.map((report) => ({
        code: report.code,
        outcome: report.outcome,
        kind: report.work.kind,
        node: report.node,
        workflow: report.workflow,
        fingerprint: report.fingerprint,
      }))
    ).toEqual([
      {
        code: "frond/defect",
        outcome: "Defect",
        kind: "workflow",
        node: null,
        workflow: { name: "signOut", run: 1 },
        fingerprint: "frond/defect|signOut|workflow",
      },
      {
        code: "Busy",
        outcome: "Failure",
        kind: "recover",
        node: null,
        workflow: { name: "signOut", run: 1 },
        fingerprint: "Busy|signOut|recover",
      },
    ]);
    expect(Frond.Report.from(outcome)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("receives a call's failure once when a workflow program ends with it", async () => {
    const { runtime, received } = await reported();
    const Poll = Frond.Workflow.define({
      name: "poll",
      program: (current) => current.handle(Ledger).operations.poll(),
      recover: () => Effect.void,
    });
    const outcome = await Frond.runEffect(runtime.workflow(Poll));
    await run(turns);
    expect(received.map((report) => report.work.kind)).toEqual(["call"]);
    expect(Frond.Report.from(outcome)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("receives a call's failure once when a workflow program dies with it", async () => {
    const { runtime, received } = await reported();
    const Poll = Frond.Workflow.define({
      name: "poll",
      program: (current) => Effect.orDie(current.handle(Ledger).operations.poll()),
      recover: () => Effect.void,
    });
    const outcome = await Frond.runEffect(runtime.workflow(Poll));
    await run(turns);
    expect(outcome._tag).toBe("Defect");
    expect(received.map((report) => report.work.kind)).toEqual(["call"]);
    expect(Frond.Report.from(outcome)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("receives a defect of its own for a workflow program that dies with a silenced or expected call's failure", async () => {
    const all: Array<Frond.Report> = [];
    const { runtime, received } = await reported([
      {
        name: "all",
        expected: true,
        receive: (report) =>
          Effect.sync(() => {
            all.push(report);
          }),
      },
    ]);
    const Hush = Frond.Workflow.define({
      name: "hush",
      program: (current) => Effect.orDie(current.handle(Ledger).operations.hush()),
      recover: () => Effect.void,
    });
    const Wait = Frond.Workflow.define({
      name: "wait",
      program: (current) => Effect.orDie(current.handle(Ledger).operations.wait()),
      recover: () => Effect.void,
    });
    const hushed = await Frond.runEffect(runtime.workflow(Hush));
    const waited = await Frond.runEffect(runtime.workflow(Wait));
    await run(turns);
    expect([hushed._tag, waited._tag]).toEqual(["Defect", "Defect"]);
    const shape = (report: Frond.Report) =>
      `${report.code} ${report.report} ${report.work.kind} ${report.workflow?.name ?? "-"}`;
    expect(received.map(shape)).toEqual([
      "frond/defect report workflow hush",
      "frond/defect report workflow wait",
    ]);
    expect(all.map(shape)).toEqual([
      "frond/defect report workflow hush",
      "Busy expected call -",
      "frond/defect report workflow wait",
    ]);
    expect(Frond.Report.from(hushed)).toBe(received[0]);
    expect(Frond.Report.from(waited)).toBe(received[1]);
    await run(runtime.stop);
  });

  test("receives a defect of its own for a body that dies with a silenced or expected call's failure", async () => {
    const all: Array<Frond.Report> = [];
    const { runtime, received } = await reported([
      {
        name: "all",
        expected: true,
        receive: (report) =>
          Effect.sync(() => {
            all.push(report);
          }),
      },
    ]);
    class Books extends Frond.Node(
      {
        name: "Books",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("books");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          hush: Frond.Operation(
            function* (ctx) {
              return yield* Effect.orDie(ctx.dependencies.ledger.operations.hush());
            },
            { timeout: "unbounded", admission: "queue" }
          ),
          wait: Frond.Operation(
            function* (ctx) {
              return yield* Effect.orDie(ctx.dependencies.ledger.operations.wait());
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const books = runtime.handle(Books);
    const hushed = await errorOf(books.operations.hush());
    const waited = await errorOf(books.operations.wait());
    await run(turns);
    expect([hushed._tag, waited._tag]).toEqual(["Defect", "Defect"]);
    const shape = (report: Frond.Report) =>
      `${report.code} ${report.report} ${report.node?.name ?? "-"} ${report.work.call ?? "-"}`;
    expect(received.map(shape)).toEqual([
      "frond/defect report Books hush",
      "frond/defect report Books wait",
    ]);
    expect(all.map(shape)).toEqual([
      "frond/defect report Books hush",
      "Busy expected Ledger wait",
      "frond/defect report Books wait",
    ]);
    expect(Frond.Report.from(hushed)).toBe(received[0]);
    expect(Frond.Report.from(waited)).toBe(received[1]);
    await run(runtime.stop);
  });

  test("receives a call's failure once when a live body dies with it, and a defect when it was silenced", async () => {
    const { runtime, received } = await reported();
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ticker");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          yield* Effect.orDie(ctx.dependencies.ledger.operations.poll());
        }),
      }
    ) {}
    class Hushed extends Frond.Node(
      {
        name: "Hushed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("hushed");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* (ctx) {
          yield* Effect.orDie(ctx.dependencies.ledger.operations.hush());
        }),
      }
    ) {}
    await run(runtime.handle(Ticker).read);
    await run(turns);
    await run(turns);
    await run(runtime.handle(Hushed).read);
    await run(turns);
    await run(turns);
    expect(
      received.map((report) => `${report.code} ${report.node?.name} ${report.work.kind}`)
    ).toEqual(["Busy Ledger call", "frond/defect Hushed live"]);
    await run(runtime.stop);
  });

  test("receives a defect for a workflow program that interrupted itself, as its callers are answered", async () => {
    const { runtime, received } = await reported();
    const Upload = Frond.Workflow.define({
      name: "upload",
      program: () => Effect.interrupt,
      recover: () => Effect.void,
    });
    const outcome = await Frond.runEffect(runtime.workflow(Upload));
    await run(turns);
    expect(outcome._tag).toBe("Defect");
    expect(
      received.map((report) => ({
        code: report.code,
        outcome: report.outcome,
        kind: report.work.kind,
        workflow: report.workflow,
      }))
    ).toEqual([
      {
        code: "frond/defect",
        outcome: "Defect",
        kind: "workflow",
        workflow: { name: "upload", run: 1 },
      },
    ]);
    expect(Frond.Report.from(outcome)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("written as a class receives each report, as a sink written as one receives each event", async () => {
    class Collect implements Frond.Reporter {
      readonly name = "collect";
      readonly received: Array<Frond.Report> = [];
      receive(report: Frond.Report): Effect.Effect<void> {
        return Effect.sync(() => {
          this.received.push(report);
        });
      }
    }
    class Tail implements Frond.Sink {
      readonly name = "tail";
      readonly received: Array<Frond.RuntimeEvent> = [];
      receive(event: Frond.RuntimeEvent): Effect.Effect<void> {
        return Effect.sync(() => {
          this.received.push(event);
        });
      }
    }
    const reporter = new Collect();
    const sink = new Tail();
    const runtime = await run(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [reporter],
        sinks: [sink],
      })
    );
    await errorOf(runtime.handle(Ledger).operations.poll());
    await run(turns);
    expect(reporter.received.map((report) => report.code)).toEqual(["Busy"]);
    expect(sink.received.some((event) => event._tag === "CallEnded")).toBe(true);
    await run(runtime.stop);
  });

  test("that fails, dies or throws is dropped where it is read, and every reporter reads on", async () => {
    const { runtime, received } = await reported([
      { name: "down", receive: () => Effect.fail("tracker down") },
      { name: "crashed", receive: () => Effect.die(new Error("tracker crashed")) },
      {
        name: "threw",
        receive: () => {
          throw new Error("tracker threw");
        },
      },
    ]);
    const ledger = runtime.handle(Ledger);
    await errorOf(ledger.operations.poll());
    await errorOf(ledger.operations.poll());
    await run(turns);
    expect(received.length).toBe(2);
    await run(runtime.stop);
  });

  test("a dependent's operation that ends with its dependency's call failure answers that call's report", async () => {
    const { runtime, received } = await reported();
    class Books extends Frond.Node(
      {
        name: "Books",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("books");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          sync: Frond.Operation(
            function* (ctx) {
              return yield* ctx.dependencies.ledger.operations.poll();
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const error = await errorOf(runtime.handle(Books).operations.sync());
    await run(turns);
    expect(received.map((report) => report.work.call)).toEqual(["poll"]);
    expect(Frond.Report.from(error)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("a recover that rethrows the program's defect delivers no second report", async () => {
    const { runtime, received } = await reported();
    const SignOut = Frond.Workflow.define({
      name: "signOut",
      program: () => Effect.die(new Error("half signed out")),
      recover: (cause) => Effect.failCause(cause),
    });
    const outcome = await Frond.runEffect(runtime.workflow(SignOut));
    await run(turns);
    expect(received.map((report) => report.work.kind)).toEqual(["workflow"]);
    expect(Frond.Report.from(outcome)).toBe(received[0]);
    await run(runtime.stop);
  });
  test("files an acquire's failure as a wrap in its acquire classifies it", async () => {
    const { runtime, received } = await reported();
    class Account extends Frond.Node(
      {
        name: "Account",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Frond.Failure.classify(new Busy({ retryIn: 4 }), {
              Busy: { recovery: "retry", report: "expected", fields: ["retryIn"] },
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await errorOf(runtime.handle(Account).read);
    await run(turns);
    expect(received).toEqual([]);
    const report = Frond.Report.from(error);
    expect({
      code: report?.code,
      recovery: report?.recovery,
      report: report?.report,
      kind: report?.work.kind,
      fields: report?.cause[0]?.fields,
    }).toEqual({
      code: "Busy",
      recovery: "retry",
      report: "expected",
      kind: "acquire",
      fields: { retryIn: 4 },
    });
    await run(runtime.stop);
  });

  test("receives a defect for a call whose body interrupted itself, once for all its callers", async () => {
    const { runtime, received } = await reported();
    class Upload extends Frond.Node(
      {
        name: "Upload",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("upload");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* () {
              yield* Effect.sleep(1);
              return yield* Effect.interrupt;
            },
            { timeout: "unbounded", admission: "join" }
          ),
        },
      }
    ) {}
    const upload = runtime.handle(Upload);
    await run(upload.read);
    const [left, right] = await run(
      Effect.all([Effect.flip(upload.operations.send()), Effect.flip(upload.operations.send())], {
        concurrency: "unbounded",
      })
    );
    await run(turns);
    expect(left._tag).toBe("Defect");
    expect(
      received.map((report) => ({
        code: report.code,
        outcome: report.outcome,
        kind: report.work.kind,
        operation: report.work.call,
      }))
    ).toEqual([{ code: "frond/defect", outcome: "Defect", kind: "call", operation: "send" }]);
    expect(Frond.Report.from(left)).toBe(received[0]);
    expect(Frond.Report.from(right)).toBe(received[0]);
    await run(runtime.stop);
  });

  test("receives a defect for a refresh whose body interrupted itself, once, with or without a caller", async () => {
    const { realm, runtime, received } = await reported();
    const ran: Array<string> = [];
    class Counter extends Frond.Node(
      {
        name: "Counter",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        resultValidity: { policy: "manual" },
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            ran.push("refresh");
            return yield* Effect.interrupt;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const counter = runtime.handle(Counter);
    await run(counter.read);
    // A watched value marked stale starts its refresh itself, with no caller.
    const unwatch = Realm.watch(
      realm,
      (read) => read(counter.state)._tag,
      () => undefined
    );
    const invalidate = counter.validity.invalidate;
    if (invalidate === undefined) {
      throw new Error("a manual node has invalidate");
    }
    await run(invalidate);
    await run(turns);
    const refreshState = Realm.untracked(realm, (read) => read(counter.refreshState));
    expect(ran).toEqual(["refresh"]);
    expect(refreshState._tag).toBe("Defect");
    expect(
      received.map((report) => ({
        code: report.code,
        outcome: report.outcome,
        kind: report.work.kind,
        call: report.work.call,
      }))
    ).toEqual([{ code: "frond/defect", outcome: "Defect", kind: "call", call: "refresh" }]);
    expect(Frond.Report.from(refreshState)).toBe(received[0]);
    unwatch();
    // A caller's refresh that interrupts itself is answered as a defect, with one report of its own.
    const answered = await errorOf(counter.refresh());
    await run(turns);
    expect(ran).toEqual(["refresh", "refresh"]);
    expect(answered._tag).toBe("Defect");
    expect(received.length).toBe(2);
    expect(Frond.Report.from(answered)).toBe(received[1]);
    await run(runtime.stop);
  });

  test("receives nothing for a refresh a newer one superseded or an evict ended", async () => {
    const { realm, runtime, received } = await reported();
    const ran: Array<number> = [];
    class Stock extends Frond.Node(
      {
        name: "Stock",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        params: Frond.Params((): { readonly page: number } => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* (ctx) {
            ran.push(ctx.params.page);
            return yield* Effect.never;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const stock = runtime.handle(Stock);
    await run(stock.read);
    const superseded = Effect.runFork(stock.refresh({ page: 2 }));
    await run(turns);
    const evicted = Effect.runFork(stock.refresh({ page: 3 }));
    await run(turns);
    await run(stock.evict);
    expect(await errorOf(Fiber.join(superseded))).toEqual({
      _tag: "Interrupted",
      reason: "Superseded",
    });
    expect(await errorOf(Fiber.join(evicted))).toEqual({ _tag: "Interrupted", reason: "Evicted" });
    await run(turns);
    expect(ran).toEqual([2, 3]);
    expect(Realm.untracked(realm, (read) => read(stock.refreshState))._tag).not.toBe("Defect");
    expect(received).toEqual([]);
    await run(runtime.stop);
  });
});
