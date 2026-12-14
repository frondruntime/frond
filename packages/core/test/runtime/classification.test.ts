// Failure classification: a failure is reported with its error class's own entry, or with the
// entry of a `Frond.Failure.classify` wrap around it in the body, the wrap's tag entry first, then
// the class's, then the wrap's default, else `{ recovery: "unknown", report: "report" }`. The
// report is built once, where the body that met the failure ends, and a call into another node
// keeps the report built where it failed.
import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Data, Effect, Logger, Schema } from "effect";
import { Frond } from "../../src/index";
import { errorOf, host, run, turns } from "./runtimeTestFixtures";

// An app's errors, each classified by its class.
class HttpFailed extends Frond.Failure.Tagged("HttpFailed")<{
  readonly status: number;
  readonly url: string;
}>((failure) =>
  failure.status >= 500
    ? { recovery: "retry", report: "report", fields: ["status"] }
    : { recovery: "terminal", report: "expected", fields: ["status"], group: "http-client" }
) {}
class Full extends Frond.Failure.Tagged("Full")<{ readonly seats: number }>({
  recovery: "none",
  report: "report",
  fields: ["seats"],
}) {}
class Hushed extends Frond.Failure.Tagged("Hushed")({ recovery: "none", report: "silent" }) {}
// A wire error decoded by Effect Schema.
class Gone extends Frond.Failure.SchemaTagged<Gone>()(
  "Gone",
  { id: Schema.String, code: Schema.Number },
  (failure) => ({ recovery: failure.code === 410 ? "terminal" : "retry", report: "report" })
) {}
// Errors the app does not classify by class.
class Offline extends Data.TaggedError("Offline")<{ readonly region: string }> {}
// One error object an app keeps and fails with more than once.
const reused = new Offline({ region: "eu" });
class Throwing extends Data.TaggedError("Throwing") {
  [Frond.Failure.classification](): Frond.Failure.Classification<Throwing> {
    throw new Error("classification broke");
  }
}

const reportOf = (error: Frond.ReadError): Frond.Report => {
  const report = Frond.Report.from(error);
  if (report === undefined) {
    throw new Error("no report filed");
  }
  return report;
};

const axes = (report: Frond.Report) => ({
  code: report.code,
  recovery: report.recovery,
  report: report.report,
  fields: report.cause[0]?.fields,
  fingerprint: report.fingerprint,
});

class Desk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("desk");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      fetch: Frond.Operation(
        function* (_context, status: number) {
          return yield* new HttpFailed({ status, url: "/desk" });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      book: Frond.Operation(
        function* () {
          return yield* new Full({ seats: 3 });
        },
        { admission: "queue", timeout: "1 second" }
      ),
      hush: Frond.Operation(
        function* () {
          return yield* new Hushed();
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      decode: Frond.Operation(
        function* (_context, code: number) {
          const gone = Schema.decodeUnknownSync(Gone)({ _tag: "Gone", id: "a", code });
          return yield* gone;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      plain: Frond.Operation(
        function* () {
          return yield* new Offline({ region: "eu" });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // The wrap's entry for the tag wins over the class's.
      wrapped: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Full({ seats: 3 }), {
            Full: { recovery: "retry", report: "expected" },
          });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // The wrap's default applies below the class's own entry.
      defaulted: Frond.Operation(
        function* (_context, own: boolean) {
          const failing: Effect.Effect<never, Full | Offline> = own
            ? Effect.fail(new Full({ seats: 1 }))
            : Effect.fail(new Offline({ region: "eu" }));
          return yield* Frond.Failure.classify(failing, {
            default: { recovery: "retry", report: "report", group: "wrapped" },
          });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // An error the app does not own, classified where it is met, with its fields.
      offline: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Offline({ region: "eu" }), {
            Offline: { recovery: "retry", report: "report", fields: ["region"] },
          });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // Nested wraps merge per tag, and the outer one wins for the tags it names.
      nested: Frond.Operation(
        function* (_context, inner: "Offline" | "Full") {
          const failing: Effect.Effect<never, Full | Offline> =
            inner === "Full"
              ? Effect.fail(new Full({ seats: 1 }))
              : Effect.fail(new Offline({ region: "eu" }));
          const wrapped = Frond.Failure.classify(failing, {
            Offline: { recovery: "terminal", report: "report" },
            Full: { recovery: "terminal", report: "report" },
          });
          return yield* Frond.Failure.classify(wrapped, {
            Full: { recovery: "retry", report: "expected" },
          });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A defect inside a wrap is not classified by it.
      died: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(
            Effect.andThen(Effect.die("broke"), Effect.fail(new Offline({ region: "eu" }))),
            { default: { recovery: "retry", report: "silent" } }
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A failure re-tagged after the wrap is no longer the wrap's.
      remapped: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Offline({ region: "eu" }), {
            Offline: { recovery: "retry", report: "expected" },
            default: { recovery: "terminal", report: "expected" },
          }).pipe(Effect.mapError(() => new Full({ seats: 0 })));
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      remappedPlain: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Full({ seats: 0 }), {
            Full: { recovery: "retry", report: "expected" },
            default: { recovery: "terminal", report: "expected" },
          }).pipe(Effect.mapError(() => new Offline({ region: "eu" })));
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A failure made after the wrap never passed it, whatever its tag.
      retagged: Frond.Operation(
        function* () {
          const step: Effect.Effect<never, Offline | Full> = Effect.fail(
            new Offline({ region: "eu" })
          );
          return yield* Frond.Failure.classify(step, {
            Full: { recovery: "terminal", report: "expected" },
          }).pipe(
            Effect.mapError((error) => (error._tag === "Offline" ? new Full({ seats: 0 }) : error))
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // Effect's retry fails again with a fresh cause once it gives up, which holds no label.
      retried: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(new Offline({ region: "eu" }), {
            Offline: { recovery: "terminal", report: "expected" },
          }).pipe(Effect.retry({ times: 1 }));
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A wrap around the complete retry classifies what the retry gives up with.
      objectAroundRetry: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(
            Effect.fail(new Offline({ region: "eu" })).pipe(Effect.retry({ times: 1 })),
            { Offline: { recovery: "terminal", report: "expected" } }
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A catch that fails again with the error it caught rebuilds the cause, as a retry does.
      caught: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(Effect.fail(new Offline({ region: "eu" })), {
            Offline: { recovery: "terminal", report: "expected" },
          }).pipe(Effect.catchTag("Offline", (error) => Effect.fail(error)));
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      aroundCatch: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(
            Effect.fail(new Offline({ region: "eu" })).pipe(
              Effect.catchTag("Offline", (error) => Effect.fail(error))
            ),
            { Offline: { recovery: "terminal", report: "expected" } }
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // One error object, failed with under a wrap and then without one.
      reusedQuiet: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(Effect.fail(reused), {
            Offline: { recovery: "none", report: "silent" },
          });
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      reusedPlain: Frond.Operation(
        function* () {
          return yield* Effect.fail(reused);
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      // A string too.
      aroundRetry: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(
            Effect.fail("offline").pipe(Effect.retry({ times: 1 })),
            { default: { recovery: "retry", report: "silent" } }
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      throwing: Frond.Operation(
        function* () {
          return yield* new Throwing();
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      promised: Frond.Operation(
        function* () {
          return yield* Frond.Failure.classify(
            Frond.fromPromise("SaveDesk", () => Promise.reject(new Error("offline"))),
            { SaveDesk: { recovery: "retry", report: "report" } }
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

describe("a failure's classification", () => {
  test("comes from its class: a constant, or a function of the failure", async () => {
    const { runtime, failures } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    expect(axes(reportOf(await errorOf(desk.operations.fetch(503))))).toEqual({
      code: "HttpFailed",
      recovery: "retry",
      report: "report",
      fields: { status: 503 },
      fingerprint: "HttpFailed|Desk|call",
    });
    expect(axes(reportOf(await errorOf(desk.operations.fetch(404))))).toEqual({
      code: "HttpFailed",
      recovery: "terminal",
      report: "expected",
      fields: { status: 404 },
      fingerprint: "HttpFailed|http-client|call",
    });
    expect(axes(reportOf(await errorOf(desk.operations.book())))).toEqual({
      code: "Full",
      recovery: "none",
      report: "report",
      fields: { seats: 3 },
      fingerprint: "Full|Desk|call",
    });
    // A silent failure builds no report.
    expect(Frond.Report.from(await errorOf(desk.operations.hush()))).toBeUndefined();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("of a Schema error is part of the decoded value", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    expect(reportOf(await errorOf(desk.operations.decode(410))).recovery).toBe("terminal");
    expect(reportOf(await errorOf(desk.operations.decode(503))).recovery).toBe("retry");
    await run(runtime.stop);
  });

  test("is unknown and reported for a failure with no class entry and no wrap", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    expect(axes(reportOf(await errorOf(desk.operations.plain())))).toEqual({
      code: "Offline",
      recovery: "unknown",
      report: "report",
      fields: undefined,
      fingerprint: "Offline|Desk|call",
    });
    await run(runtime.stop);
  });

  test("of a wrap's tag wins over the class's, and its default only applies below it", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const wrapped = reportOf(await errorOf(desk.operations.wrapped()));
    expect([wrapped.recovery, wrapped.report]).toEqual(["retry", "expected"]);
    // An entry lists no fields: a wrap's entry replaces the class's whole.
    expect(wrapped.cause[0]?.fields).toBeUndefined();
    const own = reportOf(await errorOf(desk.operations.defaulted(true)));
    expect([own.recovery, own.fingerprint]).toEqual(["none", "Full|Desk|call"]);
    const fallback = reportOf(await errorOf(desk.operations.defaulted(false)));
    expect([fallback.recovery, fallback.fingerprint]).toEqual(["retry", "Offline|wrapped|call"]);
    expect(axes(reportOf(await errorOf(desk.operations.offline())))).toEqual({
      code: "Offline",
      recovery: "retry",
      report: "report",
      fields: { region: "eu" },
      fingerprint: "Offline|Desk|call",
    });
    const promised = reportOf(await errorOf(desk.operations.promised()));
    expect([promised.code, promised.recovery]).toEqual(["SaveDesk", "retry"]);
    await run(runtime.stop);
  });

  test("of a wrap around the complete retry holds for a string failure, which callers see as is", async () => {
    const { runtime, failures } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const answered = await errorOf(desk.operations.aroundRetry());
    expect(answered).toEqual({ _tag: "Failed", failure: "offline" });
    expect(Frond.Report.from(answered)).toBeUndefined();
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("of a wrap stays with its own occurrence: an error object failed with again reads its class", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    expect(Frond.Report.from(await errorOf(desk.operations.reusedQuiet()))).toBeUndefined();
    const plain = reportOf(await errorOf(desk.operations.reusedPlain()));
    expect([plain.recovery, plain.report]).toEqual(["unknown", "report"]);
    await run(runtime.stop);
  });

  test("of a wrap inside a retry is lost when the retry gives up, and holds around it", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const retried = reportOf(await errorOf(desk.operations.retried()));
    expect([retried.code, retried.recovery, retried.report]).toEqual([
      "Offline",
      "unknown",
      "report",
    ]);
    const around = reportOf(await errorOf(desk.operations.objectAroundRetry()));
    expect([around.code, around.recovery, around.report]).toEqual([
      "Offline",
      "terminal",
      "expected",
    ]);
    await run(runtime.stop);
  });

  test("of a wrap inside a catch that fails again is lost, and holds around it", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const caught = reportOf(await errorOf(desk.operations.caught()));
    expect([caught.recovery, caught.report]).toEqual(["unknown", "report"]);
    const around = reportOf(await errorOf(desk.operations.aroundCatch()));
    expect([around.recovery, around.report]).toEqual(["terminal", "expected"]);
    await run(runtime.stop);
  });

  test("of nested wraps merges per tag, the outer one winning for the tags it names", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const outer = reportOf(await errorOf(desk.operations.nested("Full")));
    expect([outer.recovery, outer.report]).toEqual(["retry", "expected"]);
    const inner = reportOf(await errorOf(desk.operations.nested("Offline")));
    expect([inner.recovery, inner.report]).toEqual(["terminal", "report"]);
    await run(runtime.stop);
  });

  test("of a wrap never reaches a defect inside it", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const died = reportOf(await errorOf(desk.operations.died()));
    expect([died.code, died.recovery, died.report]).toEqual(["frond/defect", "unknown", "report"]);
    await run(runtime.stop);
  });

  test("of a wrap's tag entry no longer applies to a failure re-tagged outside it", async () => {
    const { runtime } = host();
    const desk = runtime.handle(Desk);
    await run(desk.read);
    // The new failure's class entry wins over the wrap's default.
    const remapped = reportOf(await errorOf(desk.operations.remapped()));
    expect([remapped.code, remapped.recovery, remapped.report]).toEqual(["Full", "none", "report"]);
    // A failure made after the wrap with a tag the wrap names takes its class's entry.
    const retagged = reportOf(await errorOf(desk.operations.retagged()));
    expect([retagged.code, retagged.recovery, retagged.report]).toEqual(["Full", "none", "report"]);
    // With no class entry, the wrap's default still applies.
    const plain = reportOf(await errorOf(desk.operations.remappedPlain()));
    expect([plain.code, plain.recovery, plain.report]).toEqual(["Offline", "terminal", "expected"]);
    await run(runtime.stop);
  });

  test("that throws reads as unclassified, is logged once, and keeps the call's answer", async () => {
    const lines: Array<unknown> = [];
    const logger = Logger.make(({ message, cause }) => {
      lines.push([message, Cause.squash(cause)]);
    });
    const runtime = await run(
      Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }).pipe(
        Effect.provide(Logger.layer([logger]))
      )
    );
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const error = await errorOf(desk.operations.throwing());
    expect(error._tag).toBe("Failed");
    const report = reportOf(error);
    expect([report.code, report.recovery, report.report]).toEqual([
      "Throwing",
      "unknown",
      "report",
    ]);
    await run(Effect.yieldNow);
    expect(lines).toEqual([
      [
        ["frond: a failure's classification threw; it is reported as unclassified"],
        new Error("classification broke"),
      ],
    ]);
    await run(runtime.stop);
  });

  test("of TimedOut is retry and reported", async () => {
    class Slow extends Frond.Node(
      { name: "Slow", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("slow");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          wait: Frond.Operation(
            function* () {
              return yield* Effect.never;
            },
            { admission: "queue", timeout: "1 millis" }
          ),
        },
      }
    ) {}
    const { runtime } = host();
    const slow = runtime.handle(Slow);
    await run(slow.read);
    const report = reportOf(await errorOf(slow.operations.wait()));
    expect([report.code, report.recovery, report.report]).toEqual(["TimedOut", "retry", "report"]);
    await run(runtime.stop);
  });
});

describe("a classified failure", () => {
  test("is reported the same way from an acquire, a refresh and a workflow's recover", async () => {
    class Shelf extends Frond.Node(
      { name: "Shelf", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Frond.Failure.classify(new Offline({ region: "eu" }), {
              Offline: { recovery: "retry", report: "report" },
            });
          },
          { timeout: "1 second" }
        ),
      }
    ) {}
    class Stock extends Frond.Node(
      { name: "Stock", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("stock");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            return yield* new Full({ seats: 2 });
          },
          { timeout: "1 second" }
        ),
      }
    ) {}
    const Restock = Frond.Workflow.define({
      name: "Restock",
      program: () => Effect.die("program died"),
      recover: () => Effect.fail(new HttpFailed({ status: 502, url: "/restock" })),
    });
    const { runtime } = host();
    const acquired = reportOf(await errorOf(runtime.handle(Shelf).read));
    expect([acquired.code, acquired.recovery, acquired.work.kind]).toEqual([
      "Offline",
      "retry",
      "acquire",
    ]);
    const stock = runtime.handle(Stock);
    await run(stock.read);
    const refreshed = reportOf(await errorOf(stock.refresh()));
    expect(axes(refreshed)).toEqual({
      code: "Full",
      recovery: "none",
      report: "report",
      fields: { seats: 2 },
      fingerprint: "Full|Stock|call",
    });
    await run(runtime.stop);
    const received: Array<Frond.Report> = [];
    const reporting = await run(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [
          { name: "collect", receive: (report) => Effect.sync(() => received.push(report)) },
        ],
      })
    );
    await run(Effect.flip(reporting.workflow(Restock)));
    await run(turns);
    await run(reporting.stop);
    expect(received.map((report) => [report.code, report.work.kind, report.recovery])).toEqual([
      ["frond/defect", "workflow", "unknown"],
      ["HttpFailed", "recover", "retry"],
    ]);
  });

  test("that a call into another node answered keeps the report built where it failed", async () => {
    class Front extends Frond.Node(
      {
        name: "Front",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ desk: Frond.Dependency.on(Desk) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("front");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          // A wrap in the forwarding body does not reclassify the answer it forwards.
          forward: Frond.Operation(
            function* (context) {
              return yield* Frond.Failure.classify(
                Effect.andThen(
                  context.dependencies.desk.operations.fetch(503),
                  Effect.fail(new Offline({ region: "eu" }))
                ),
                { default: { recovery: "terminal", report: "expected" } }
              );
            },
            { admission: "queue", timeout: "unbounded" }
          ),
          // A body that takes the failure out and fails with it again met a new occurrence.
          rethrow: Frond.Operation(
            function* (context) {
              const answer = yield* Effect.flip(context.dependencies.desk.operations.fetch(503));
              if (answer._tag !== "Failed" || !(answer.failure instanceof HttpFailed)) {
                return yield* Effect.die(answer);
              }
              return yield* Frond.Failure.classify(Effect.fail(answer.failure), {
                HttpFailed: { recovery: "none", report: "expected" },
              });
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    const { runtime } = host();
    const front = runtime.handle(Front);
    await run(front.read);
    const forwarded = reportOf(await errorOf(front.operations.forward()));
    expect([forwarded.node?.name, forwarded.recovery, forwarded.report]).toEqual([
      "Desk",
      "retry",
      "report",
    ]);
    const rethrown = reportOf(await errorOf(front.operations.rethrow()));
    expect([rethrown.node?.name, rethrown.recovery, rethrown.report]).toEqual([
      "Front",
      "none",
      "expected",
    ]);
    await run(runtime.stop);
  });
});

// Types only: what the declarations accept and refuse.
export const refused = (): ReadonlyArray<unknown> => {
  // @ts-expect-error the entry is required
  class Forgotten extends Frond.Failure.Tagged("Forgotten")<{ readonly seats: number }>() {}
  class WrongField extends Frond.Failure.Tagged("WrongField")<{ readonly seats: number }>({
    recovery: "none",
    report: "report",
    // @ts-expect-error a field the error does not have
    fields: ["chairs"],
  }) {}
  // @ts-expect-error the entry is required
  class WireForgotten extends Frond.Failure.SchemaTagged<WireForgotten>()("WireForgotten", {
    id: Schema.String,
  }) {}
  const wrongTag = Frond.Failure.classify(new Offline({ region: "eu" }), {
    // @ts-expect-error a tag the Effect cannot fail with
    Full: { recovery: "retry", report: "report" },
  });
  const wrongWrapField = Frond.Failure.classify(new Offline({ region: "eu" }), {
    // @ts-expect-error a field Offline does not have
    Offline: { recovery: "retry", report: "report", fields: ["seats"] },
  });
  const defaultField = Frond.Failure.classify(new Offline({ region: "eu" }), {
    // @ts-expect-error a default classifies no failure in particular, so it lists no field
    default: { recovery: "retry", report: "report", fields: ["region"] },
  });
  const nothing = Frond.Failure.classify(
    Effect.succeed(1),
    // @ts-expect-error an Effect that cannot fail has nothing to classify
    { default: { recovery: "retry", report: "report" } }
  );
  const desk = ({} as Frond.Runtime).handle(Desk);
  const intoAnotherNode = Frond.Failure.classify(
    desk.operations.book(),
    // @ts-expect-error a call into another node keeps the report built where it failed
    { default: { recovery: "retry", report: "report" } }
  );
  const options = Frond.Operation(
    function* () {
      return yield* new Offline({ region: "eu" });
    },
    {
      admission: "queue",
      timeout: "unbounded",
      // @ts-expect-error classification is not an option
      failures: { Offline: { recovery: "retry", report: "report" } },
    }
  );
  return [
    Forgotten,
    WrongField,
    WireForgotten,
    wrongTag,
    wrongWrapField,
    defaultField,
    nothing,
    intoAnotherNode,
    options,
  ];
};
// @ts-expect-error the failures map is gone
export type FailuresMap = Frond.Failures<Offline>;
