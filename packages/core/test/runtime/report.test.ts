// Failure reports: one plain object per failure or defect of an acquire, a call or a refresh,
// built where the work ended, classified by its failure's class or a wrap in its body, and found
// from every answer that carries that occurrence. `toError` and `tags` export one with no vendor
// in sight.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Data, Deferred, Effect, Exit, Fiber, Option, Tracer } from "effect";
import { Frond } from "../../src/index";
import { makeScheduler } from "../../src/kernel/scheduler";
import { makeRuntime } from "../../src/runtime/runtime";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

class NotFound extends Data.TaggedError("NotFound")<{
  readonly resource: string;
  readonly token: string;
  readonly account: { readonly id: string };
}> {}

class Busy extends Data.TaggedError("Busy")<{ readonly retryIn: number }> {}

class Orders extends Frond.Node(
  {
    name: "Orders",
    key: Frond.Key.structure<{ readonly shopId: string }>(),
    result: Frond.Result.type<{ count: number }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ count: 0 });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      load: Frond.Operation(
        function* (_ctx, id: string) {
          return yield* Frond.Failure.classify(
            new NotFound({
              resource: `order ${id}`,
              token: "secret-token",
              account: { id: "secret-account" },
            }),
            {
              NotFound: {
                recovery: "terminal",
                report: "report",
                fields: ["resource", "token", "account"],
                group: "orders-missing",
              },
            }
          );
        },
        { timeout: "unbounded", admission: "join" }
      ),
      poll: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Busy({ retryIn: 5 }), {
            Busy: { recovery: "retry", report: "expected" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      ping: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Busy({ retryIn: 1 }), {
            Busy: { recovery: "retry", report: "silent" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      crash: Frond.Operation(
        function* () {
          return yield* Effect.die(new Error("ledger corrupt"));
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      refuse: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(Effect.fail("refused"), {
            default: { recovery: "none", report: "report" },
          });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

const reportOf = (error: Frond.ReadError): Frond.Report => {
  const report = Frond.Report.from(error);
  if (report === undefined) {
    throw new Error(`no report filed for ${JSON.stringify(error)}`);
  }
  return report;
};

describe("a failure report", () => {
  test("is filed once for a failed call, with its classification, ids and listed fields", async () => {
    const { runtime, failures } = host();
    const orders = runtime.handle(Orders, { shopId: "secret-shop" });
    await run(orders.read);
    const error = await errorOf(orders.operations.load("secret-input"));
    const report = reportOf(error);
    expect(report).toEqual({
      id: report.id,
      code: "NotFound",
      outcome: "Failure",
      recovery: "terminal",
      report: "report",
      runtime: runtime.id,
      node: { name: "Orders", incarnation: 1 },
      work: { kind: "call", call: "load", run: null, job: report.work.job },
      workflow: null,
      cause: [
        {
          name: "NotFound",
          fields: { resource: "order secret-input" },
          frames: report.cause[0]?.frames ?? [],
        },
      ],
      truncated: false,
      fingerprint: "NotFound|orders-missing|call",
      trace: null,
      at: report.at,
    });
    expect(report.id.startsWith(`${runtime.id}:`)).toBe(true);
    expect(typeof report.work.job).toBe("number");
    expect(typeof report.at).toBe("number");
    // A token-like field and an object field never travel, even when listed.
    expect(JSON.stringify(report)).not.toContain("secret-token");
    expect(JSON.stringify(report)).not.toContain("secret-account");
    expect(JSON.stringify(report)).not.toContain("secret-shop");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("is the same report for every caller that joined the call", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    await run(orders.read);
    const [left, right] = await run(
      Effect.all(
        [Effect.flip(orders.operations.load("1")), Effect.flip(orders.operations.load("1"))],
        { concurrency: "unbounded" }
      )
    );
    expect(reportOf(left)).toBe(reportOf(right));
    await run(runtime.stop);
  });

  test("is found from the promise face's outcome and from what getOrThrow throws", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    const outcome = await Frond.runEffect(orders.operations.load("1"));
    const report = Frond.Report.from(outcome);
    expect(report?.code).toBe("NotFound");
    let thrown: unknown;
    try {
      Frond.Outcome.getOrThrow(outcome);
    } catch (error) {
      thrown = error;
    }
    expect(Frond.Report.from(thrown)).toBe(report);
    await run(runtime.stop);
  });

  test("classifies a defect as reported, with a frond code", async () => {
    const { runtime, failures } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    const report = reportOf(await errorOf(orders.operations.crash()));
    expect({
      code: report.code,
      outcome: report.outcome,
      recovery: report.recovery,
      report: report.report,
      fingerprint: report.fingerprint,
      head: report.cause[0]?.name,
      message: report.cause[0]?.message,
    }).toEqual({
      code: "frond/defect",
      outcome: "Defect",
      recovery: "unknown",
      report: "report",
      fingerprint: "frond/defect|Orders|call",
      head: "Error",
      message: "ledger corrupt",
    });
    expect(report.cause[0]?.frames.length).toBeGreaterThan(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("files an expected failure, files no silent one, and reads a default entry", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    expect(reportOf(await errorOf(orders.operations.poll())).report).toBe("expected");
    const silent = await errorOf(orders.operations.ping());
    expect(silent._tag).toBe("Failed");
    expect(Frond.Report.from(silent)).toBeUndefined();
    const refused = reportOf(await errorOf(orders.operations.refuse()));
    expect({ code: refused.code, recovery: refused.recovery, head: refused.cause[0] }).toEqual({
      code: "frond/failure",
      recovery: "none",
      head: { name: "NonError", message: "refused", frames: [] },
    });
    await run(runtime.stop);
  });

  test("is filed for a failed acquire, and every reader, caller and dependent finds it", async () => {
    const { runtime, realm } = host();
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
        operations: {
          renew: Frond.Operation(function* () {}, { timeout: "unbounded", admission: "queue" }),
        },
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
    const session = runtime.handle(Session);
    const report = reportOf(await errorOf(session.read));
    expect({
      code: report.code,
      recovery: report.recovery,
      report: report.report,
      node: report.node,
      work: report.work,
      fingerprint: report.fingerprint,
    }).toEqual({
      code: "Busy",
      recovery: "unknown",
      report: "report",
      node: { name: "Session", incarnation: 1 },
      work: { kind: "acquire", call: null, run: null, job: report.work.job },
      fingerprint: "Busy|Session|acquire",
    });
    expect(reportOf(await errorOf(session.read))).toBe(report);
    expect(reportOf(await errorOf(session.operations.renew()))).toBe(report);
    expect(Frond.Report.from(Realm.untracked(realm, (read) => read(session.state)))).toBe(report);
    expect(reportOf(await errorOf(runtime.handle(Profile).read))).toBe(report);
    await run(runtime.stop);
  });

  test("is filed for a failed refresh, classified by a wrap in the refresh's body", async () => {
    const { runtime } = host();
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        params: Frond.Params(() => ({ page: 1 })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("feed");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            return yield* Frond.Failure.classify(new Busy({ retryIn: 2 }), {
              Busy: { recovery: "retry", report: "report", fields: ["retryIn"] },
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    const report = reportOf(await errorOf(feed.refresh({ page: 2 })));
    expect({
      recovery: report.recovery,
      work: report.work,
      fields: report.cause[0]?.fields,
    }).toEqual({
      recovery: "retry",
      work: { kind: "call", call: "refresh", run: null, job: report.work.job },
      fields: { retryIn: 2 },
    });
    await run(runtime.stop);
  });

  test("is filed for a timed-out acquire as a declared failure, retry and reported", async () => {
    const { runtime } = host();
    class Quote extends Frond.Node(
      {
        name: "Quote",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.never;
            return 0;
          },
          { timeout: "5 millis" }
        ),
      }
    ) {}
    const error = await errorOf(runtime.handle(Quote).read);
    expect(error._tag === "Failed" ? error.failure : undefined).toBeInstanceOf(Frond.TimedOut);
    const report = reportOf(error);
    expect({
      code: report.code,
      outcome: report.outcome,
      recovery: report.recovery,
      work: report.work,
      head: report.cause[0]?.name,
    }).toEqual({
      code: "TimedOut",
      outcome: "Failure",
      recovery: "retry",
      work: { kind: "acquire", call: null, run: null, job: report.work.job },
      head: "TimedOut",
    });
    await run(runtime.stop);
  });

  test("is filed for no dependent of a dependency whose failure its entry silences", async () => {
    const delivered: Array<Frond.Report> = [];
    const runtime = await run(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [
          {
            name: "collect",
            receive: (report) =>
              Effect.sync(() => {
                delivered.push(report);
              }),
          },
        ],
      })
    );
    class Quote extends Frond.Node(
      {
        name: "Quote",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Frond.Failure.classify(new Busy({ retryIn: 1 }), {
              Busy: { recovery: "retry", report: "silent" },
            });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Board extends Frond.Node(
      {
        name: "Board",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
        dependencies: Frond.Dependencies(() => ({ quote: Frond.Dependency.on(Quote) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.quote.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(Frond.Report.from(await errorOf(runtime.handle(Quote).read))).toBeUndefined();
    const error = await errorOf(runtime.handle(Board).read);
    expect(error._tag === "Failed" ? error.failure : undefined).toBeInstanceOf(
      Frond.DependencyFailed
    );
    expect(Frond.Report.from(error)).toBeUndefined();
    await run(runtime.stop);
    expect(delivered).toEqual([]);
  });

  test("names the span its work ran in when the runtime has a tracer", async () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const scheduler = Effect.runSync(makeScheduler(() => undefined));
    const runtime = Effect.runSync(
      Effect.provideService(
        makeRuntime({ closeTimeout: "unbounded", realm: Realm.make(), scheduler }),
        Tracer.Tracer,
        tracer
      )
    );
    const orders = runtime.handle(Orders, { shopId: "s" });
    const report = reportOf(await errorOf(orders.operations.load("1")));
    const call = spans.find((span) => span.name === "Frond.call");
    expect(report.trace).toEqual({
      traceId: call?.traceId ?? "",
      spanId: call?.spanId ?? "",
    });
    await run(runtime.stop);
  });
});

describe("Frond.Report.from", () => {
  test("answers undefined for a success, an interruption, and a value no runtime answered", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    expect(Frond.Report.from(await Frond.runEffect(orders.read))).toBeUndefined();
    const interrupted = await Frond.runEffect(orders.read, { signal: AbortSignal.abort() });
    expect(interrupted._tag).toBe("Interrupted");
    expect(Frond.Report.from(interrupted)).toBeUndefined();
    expect(
      Frond.Report.from(new NotFound({ resource: "r", token: "t", account: { id: "a" } }))
    ).toBeUndefined();
    expect(Frond.Report.from(undefined)).toBeUndefined();
    expect(Frond.Report.from("Failed")).toBeUndefined();
    expect(Frond.Report.from(Exit.void)).toBeUndefined();
    expect(Frond.Report.from(Option.none())).toBeUndefined();
    await run(runtime.stop);
  });
});

describe("the exporters", () => {
  test("toError answers a plain Error named for the head cause, with deeper causes nested", async () => {
    const { runtime } = host();
    class Wrapped extends Frond.Node(
      {
        name: "Wrapped",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(new Error("outer", { cause: new TypeError("inner") }));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const report = reportOf(await errorOf(runtime.handle(Wrapped).read));
    const error = Frond.Report.toError(report);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("Error");
    expect(error.message).toBe("frond/defect: outer at Wrapped");
    expect(error.stack?.split("\n")[0]).toBe("Error: frond/defect: outer at Wrapped");
    expect(error.stack?.split("\n").slice(1)).toEqual([...(report.cause[0]?.frames ?? [])]);
    const inner = error.cause;
    expect(inner).toBeInstanceOf(Error);
    expect(inner instanceof Error ? [inner.name, inner.message] : []).toEqual([
      "TypeError",
      "TypeError: inner",
    ]);
    expect(Reflect.ownKeys(error).sort()).toEqual(["cause", "message", "name", "stack"].sort());
    await run(runtime.stop);
  });

  test("tags answers flat strings with no field value or message, scrubbed last", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    const report = reportOf(await errorOf(orders.operations.load("secret-input")));
    const tags = Frond.Report.tags(report);
    expect(tags).toEqual({
      "frond.report.id": report.id,
      "frond.runtime.id": runtime.id,
      "frond.code": "NotFound",
      "frond.outcome": "Failure",
      "frond.recovery": "terminal",
      "frond.report": "report",
      "frond.fingerprint": "NotFound|orders-missing|call",
      "frond.node": "Orders",
      "frond.incarnation": "1",
      "frond.work": "call",
      "frond.call": "load",
      "frond.job": String(report.work.job),
    });
    const scrubbed = Frond.Report.tags(report, { scrub: (text) => text.replace("Orders", "X") });
    expect(scrubbed["frond.node"]).toBe("X");
    const error = Frond.Report.toError(report, { scrub: (text) => text.replace("secret", "***") });
    expect(error.message).toBe("NotFound (order ***-input) at Orders");
    await run(runtime.stop);
  });

  test("feed a capture with tags and a plain event alike, with no vendor imported", async () => {
    const { runtime } = host();
    const orders = runtime.handle(Orders, { shopId: "s" });
    const report = reportOf(await errorOf(orders.operations.load("1")));
    // Shaped as an exception tracker's capture: an error and flat tags.
    const captured: Array<{ error: Error; tags: Readonly<Record<string, string>> }> = [];
    const captureException = (error: Error, context: { tags: Readonly<Record<string, string>> }) =>
      captured.push({ error, tags: context.tags });
    // Shaped as a product analytics capture: an event name and plain properties.
    const events: Array<{ event: string; properties: unknown }> = [];
    const capture = (event: string, properties: unknown) => events.push({ event, properties });
    captureException(Frond.Report.toError(report), { tags: Frond.Report.tags(report) });
    capture("frond failure", JSON.parse(JSON.stringify(report)));
    expect(captured[0]?.tags["frond.code"]).toBe("NotFound");
    expect(events[0]?.properties).toEqual(JSON.parse(JSON.stringify(report)));
    await run(runtime.stop);
  });
});

describe("each occurrence", () => {
  test("has its own report, though its body fails with one shared failing Effect", async () => {
    const busy = Effect.fail(new Busy({ retryIn: 1 }));
    class Poller extends Frond.Node(
      {
        name: "Poller",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          poll: Frond.Operation(
            function* () {
              return yield* busy;
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const { runtime } = host();
    const poller = runtime.handle(Poller);
    await run(poller.read);
    const first = Frond.Report.from(await errorOf(poller.operations.poll()));
    const second = Frond.Report.from(await errorOf(poller.operations.poll()));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(second?.work.job).not.toBe(first?.work.job);
    await run(runtime.stop);
  });
});

describe("a failure whose tag throws when read", () => {
  test("still settles its call, and its report has the generic code", async () => {
    const { runtime, failures } = host();
    const hostile = {
      get _tag(): string {
        throw new Error("no tag for you");
      },
    };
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
              return yield* Effect.fail(hostile);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const error = await errorOf(desk.operations.book());

    expect(error).toEqual({ _tag: "Failed", failure: hostile });
    expect(reportOf(error).code).toBe("frond/failure");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

describe("a defect an operation body forwards", () => {
  test("has one report, the one built where it died", async () => {
    const delivered: Array<Frond.Report> = [];
    const runtime = await run(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [
          {
            name: "collect",
            receive: (report) =>
              Effect.sync(() => {
                delivered.push(report);
              }),
          },
        ],
      })
    );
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
            function* () {
              return yield* Effect.die(boom);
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
            function* (ctx) {
              return yield* ctx.dependencies.transport.operations.send();
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const error = await errorOf(runtime.handle(Outbox).operations.flush());
    await run(turns);

    expect(error).toEqual({ _tag: "Defect", defect: boom });
    expect(delivered.map((report) => `${report.code} ${report.node?.name}`)).toEqual([
      "frond/defect Transport",
    ]);
    expect(reportOf(error)).toBe(delivered[0] as Frond.Report);
    await run(runtime.stop);
  });
});

describe("a call's finalizer that dies while the call is interrupted", () => {
  test("is filed as a defect report and logged through the scheduler", async () => {
    const failures: Array<unknown> = [];
    const scheduler = Effect.runSync(makeScheduler((error) => failures.push(error)));
    const delivered: Array<Frond.Report> = [];
    const runtime = Effect.runSync(
      makeRuntime({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        scheduler,
        reporters: [
          {
            name: "collect",
            receive: (report) =>
              Effect.sync(() => {
                delivered.push(report);
              }),
          },
        ],
      })
    );
    const broken = new Error("socket close failed");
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
          query: Frond.Operation(
            function* (_ctx, text: string) {
              if (text === "first") {
                yield* Effect.addFinalizer(() => Effect.die(broken));
                yield* Effect.never;
              }
              return text.length;
            },
            { timeout: "unbounded", admission: "latest" }
          ),
        },
      }
    ) {}
    const search = runtime.handle(Search);
    await run(search.read);
    const first = Effect.runFork(Effect.flip(search.operations.query("first")));
    await run(turns);
    expect(await run(search.operations.query("second"))).toBe(6);
    const superseded = await run(Fiber.join(first));
    await run(turns);

    expect(superseded).toEqual({ _tag: "Interrupted", reason: "Superseded" });
    expect(delivered.map((report) => `${report.code} ${report.node?.name}`)).toEqual([
      "frond/defect Search",
    ]);
    expect(failures).toEqual([broken]);
    await run(runtime.stop);
    expect(failures).toEqual([broken]);
  });

  test("is answered to the caller, and not logged, when it died under the body's own interrupt", async () => {
    const { runtime, failures } = host();
    const broken = new Error("socket close failed");
    class Search extends Frond.Node(
      { name: "Search", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          query: Frond.Operation(
            function* () {
              const socket = yield* Effect.forkChild(
                Effect.scoped(
                  Effect.gen(function* () {
                    yield* Effect.addFinalizer(() => Effect.die(broken));
                    return yield* Effect.never;
                  })
                )
              );
              yield* Effect.yieldNow;
              yield* Fiber.interrupt(socket);
              return yield* Fiber.join(socket);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const search = runtime.handle(Search);
    await run(search.read);
    expect(await errorOf(search.operations.query())).toEqual({ _tag: "Defect", defect: broken });
    await run(turns);
    expect(failures).toEqual([]);
    await run(runtime.stop);
  });
});

describe("a defect no caller is left to take", () => {
  test("is logged when a watcher of busy makes the caller leave after the call settled", async () => {
    const { runtime, realm, failures } = host();
    const broken = new Error("close failed");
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
          save: Frond.Operation(
            function* () {
              yield* Effect.addFinalizer(() => Effect.die(broken));
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const controller = new AbortController();
    // The lane goes idle as the call settles, before its answer reaches the caller.
    const unwatch = Realm.watch(realm, desk.busy, (busy) => {
      if (!busy) {
        controller.abort();
      }
    });
    const answer = await Frond.runEffect(desk.operations.save(), { signal: controller.signal });
    unwatch();
    await run(runtime.stop);
    expect(answer).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    expect(failures).toEqual([broken]);
  });
});

describe("a call's finalizer that dies after its body failed", () => {
  // A desk whose `save` holds a finalizer that dies, and fails once `finish` opens.
  const deskOf = (
    broken: Error,
    started: Deferred.Deferred<void>,
    finish: Deferred.Deferred<void>
  ) =>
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
          save: Frond.Operation(
            function* () {
              yield* Effect.addFinalizer(() => Effect.die(broken));
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(finish);
              return yield* Effect.fail("offline");
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {};

  test("is logged, and the caller's answer still holds the body's error", async () => {
    const { runtime, failures } = host();
    const broken = new Error("close failed");
    const started = open();
    const finish = open();
    const desk = runtime.handle(deskOf(broken, started, finish));
    await run(desk.read);
    const saving = Frond.runEffect(desk.operations.save());
    await run(Deferred.await(started));
    release(finish);
    const answer = await saving;
    await run(turns);
    await run(runtime.stop);
    expect(answer).toEqual({ _tag: "Failure", error: "offline" });
    expect(failures).toEqual([broken]);
  });

  test("fails the Effect face with Failed holding the body's error", async () => {
    const { runtime, failures } = host();
    const broken = new Error("close failed");
    const started = open();
    const finish = open();
    const desk = runtime.handle(deskOf(broken, started, finish));
    await run(desk.read);
    const saving = run(Effect.flip(desk.operations.save()));
    await run(Deferred.await(started));
    release(finish);
    const error = await saving;
    await run(turns);
    await run(runtime.stop);
    expect(error).toEqual({ _tag: "Failed", failure: "offline" });
    expect(failures).toEqual([broken]);
  });

  test("is logged when the caller leaves in the turn the body fails", async () => {
    const { runtime, failures } = host();
    const broken = new Error("close failed");
    const started = open();
    const finish = open();
    const desk = runtime.handle(deskOf(broken, started, finish));
    await run(desk.read);
    const controller = new AbortController();
    const saving = Frond.runEffect(desk.operations.save(), { signal: controller.signal });
    await run(Deferred.await(started));
    release(finish);
    controller.abort();
    const answer = await saving;
    await run(turns);
    await run(runtime.stop);
    expect(answer).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    // The body's own error, which nobody took either, may be logged beside it.
    expect(failures).toContain(broken);
  });
});

describe("a call's finalizer that dies after every caller left", () => {
  test("is logged through the scheduler when the only caller leaves just after the body is let finish", async () => {
    const { runtime, failures } = host();
    const [started, finish] = [open(), open()];
    const broken = new Error("socket close failed");
    class Search extends Frond.Node(
      { name: "Search", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          query: Frond.Operation(
            function* () {
              yield* Effect.addFinalizer(() => Effect.die(broken));
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(finish);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const search = runtime.handle(Search);
    await run(search.read);
    const leaving = new AbortController();
    const querying = Frond.runEffect(search.operations.query(), { signal: leaving.signal });
    await run(Deferred.await(started));
    release(finish);
    leaving.abort();
    expect(await querying).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    await run(turns);
    await run(runtime.stop);
    expect(failures).toEqual([broken]);
  });
});

describe("a defect no answer holds", () => {
  test("of a refresh finalizer, with no caller on the refresh, is logged", async () => {
    const realm = Realm.make();
    const { runtime, failures } = host(realm);
    const broken = new Error("refresh finalizer died");
    class Feed extends Frond.Node(
      {
        name: "Feed",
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
            yield* Effect.addFinalizer(() => Effect.die(broken));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const feed = runtime.handle(Feed);
    await run(feed.read);
    await run(feed.validity.invalidate);
    await run(feed.read);
    await run(turns);
    const refreshState = Realm.untracked(realm, (read) => read(feed.refreshState));
    await run(runtime.stop);
    expect(refreshState._tag).toBe("Defect");
    expect(failures).toEqual([broken]);
  });

  test("of an acquire that dies after its only reader left is logged", async () => {
    const { runtime, failures } = host();
    const broken = new Error("acquire died");
    const dying: Array<string> = [];
    const started = open();
    const gate = open();
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(gate);
            dying.push("dying");
            return yield* Effect.die(broken);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const controller = new AbortController();
    const reading = Frond.runEffect(runtime.handle(Source).read, { signal: controller.signal });
    await run(Deferred.await(started));
    // The acquire dies as the gate opens, in the same turn its only reader leaves.
    release(gate);
    controller.abort();
    await reading;
    await run(turns);
    await run(runtime.stop);
    expect(dying).toEqual(["dying"]);
    expect(failures).toEqual([broken]);
  });

  // The readers and queued callers of an acquire that dies, those `leave` marks leaving `hops`
  // scheduler jobs after its gate opens: before its settle, between the settle and their answers,
  // or after them. A defect none of them hears is logged once, and one that one of them hears is
  // never logged.
  const leaving = async (
    who: ReadonlyArray<"reader" | "caller">,
    leave: ReadonlyArray<boolean>,
    hops: number
  ) => {
    const { runtime, failures, scheduler } = host();
    const broken = new Error("acquire died");
    const gate = open();
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(gate);
            return yield* Effect.die(broken);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* () {
              return yield* Effect.succeed("saved");
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const source = runtime.handle(Source);
    const exits = await run(
      Effect.gen(function* () {
        const fibers: Array<Fiber.Fiber<unknown, Frond.ReadError>> = [];
        for (const one of who) {
          const work: Effect.Effect<unknown, Frond.ReadError> =
            one === "reader" ? source.read : source.operations.save();
          fibers.push(yield* Effect.forkChild(work, { startImmediately: true }));
          yield* turns;
        }
        release(gate);
        // Each hop is one task on the instances' scheduler, the queue the settle and its answers
        // are jobs on, so the callers leave between any two of them.
        const hop = (left: number): void => {
          if (left === 0) {
            fibers.forEach((fiber, index) => {
              if (leave[index] === true) {
                fiber.interruptUnsafe();
              }
            });
            return;
          }
          scheduler.post("hop", () => {
            hop(left - 1);
            return [];
          });
        };
        hop(hops);
        yield* turns;
        return yield* Effect.forEach(fibers, (fiber) => Fiber.await(fiber));
      })
    );
    await run(turns);
    await run(runtime.stop);
    const answered = exits.map((exit) =>
      Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? "left" : "answered"
    );
    return { answered, logged: failures.filter((each) => each === broken).length };
  };

  for (const [name, who, leave] of [
    ["its only reader leaves", ["reader"], [true]],
    ["each of its two readers leaves", ["reader", "reader"], [true, true]],
    ["one of its two readers leaves", ["reader", "reader"], [true, false]],
    ["its only queued caller leaves", ["caller"], [true]],
    ["its reader and its queued caller leave", ["reader", "caller"], [true, true]],
  ] as const) {
    test(`of an acquire that dies as ${name}, however late, is logged once unless heard`, async () => {
      for (let hops = 0; hops < 12; hops += 1) {
        const { answered, logged } = await leaving(who, leave, hops);
        const anyHeard = answered.some((each) => each === "answered");
        expect({ hops, answered, logged }).toEqual({
          hops,
          answered,
          logged: anyHeard ? 0 : 1,
        });
      }
    });
  }

  test("of an evicted acquire whose interruption cleanup dies is logged", async () => {
    const { runtime, failures } = host();
    const broken = new Error("interruption cleanup died");
    const started = open();
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.succeed(started, undefined);
            return yield* Effect.ensuring(Effect.never, Effect.die(broken));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const source = runtime.handle(Source);
    const reading = Frond.runEffect(source.read);
    await run(Deferred.await(started));
    await run(source.evict);
    await reading;
    await run(turns);
    await run(runtime.stop);
    expect(failures).toEqual([broken]);
  });

  test("of two acquire finalizers that die at stop is logged for each", async () => {
    const { runtime, failures } = host();
    const first = new Error("first finalizer died");
    const second = new Error("second finalizer died");
    class Source extends Frond.Node(
      { name: "Source", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.die(first));
            yield* Effect.addFinalizer(() => Effect.die(second));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await run(runtime.handle(Source).read);
    await run(Effect.exit(runtime.stop));
    await run(turns);
    expect(failures).toHaveLength(2);
    expect(failures).toContain(first);
    expect(failures).toContain(second);
  });
});
