// A body declared with `defects: "opaque"`: a defect that ends it reaches no outlet with its own
// text. Each outlet is read here as an app would read it: the reporters, the events, the spans of a
// tracer the host provided, the log lines of a logger it provided, and the caller's outcome. The
// report is still filed, naming the node, the body and the span it ran in.
import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Cause, Deferred, Effect, Exit, Fiber, Logger, Stream, Tracer } from "effect";
import { Frond } from "../../src/index";
import { errorOf, run, turns } from "./runtimeTestFixtures";

const secret = "hunter2-password";

/** Every outlet's text, written out so a search for the secret sees what each holds. */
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

/** A runtime whose every outlet is collected: reports, events, spans and log lines. */
const watched = async () => {
  const reports: Array<Frond.Report> = [];
  const lines: Array<string> = [];
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const logger = Logger.make(({ message, cause }) => {
    lines.push(textOf([message, cause]));
  });
  const runtime = await run(
    Effect.withSpan(
      Frond.Runtime.start({
        closeTimeout: "unbounded",
        realm: Realm.make(),
        reporters: [
          {
            name: "collect",
            receive: (report) =>
              Effect.sync(() => {
                reports.push(report);
              }),
          },
        ],
      }),
      "host"
    ).pipe(Effect.provideService(Tracer.Tracer, tracer), Effect.provide(Logger.layer([logger])))
  );
  const recording = Effect.runSync(
    Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
  );
  const finish = async () => {
    await run(turns);
    await run(runtime.stop);
    // A log line runs in a task of its own, so the wait lets one land.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const events = await run(Fiber.join(recording));
    const spanText = textOf(
      spans.map((span) => ({
        name: span.name,
        attributes: Object.fromEntries(span.attributes),
        events: span.events,
        status: span.status,
      }))
    );
    return { reports, lines, events, spanText };
  };
  return { runtime, finish };
};

/** What the outlets hold for one opaque defect: no secret, and the report still placed. */
const expectOpaque = (
  seen: Awaited<ReturnType<Awaited<ReturnType<typeof watched>>["finish"]>>,
  caller: unknown,
  where: { readonly node: string; readonly kind: Frond.WorkKind; readonly call: string | null }
) => {
  const label = `${where.node}.${where.call ?? where.kind} crashed`;
  for (const outlet of [
    textOf(seen.reports),
    textOf(seen.events),
    seen.spanText,
    textOf(seen.lines),
    textOf(caller),
  ]) {
    expect(outlet).not.toContain(secret);
  }
  const report = seen.reports.find((each) => each.outcome === "Defect");
  expect(report?.node?.name).toBe(where.node);
  expect(report?.work.kind).toBe(where.kind);
  expect(report?.work.call).toBe(where.call);
  expect(report?.cause[0]?.message).toBe(label);
  expect(report?.trace).not.toBeNull();
  expect(seen.spanText).toContain(label);
};

describe('a body declared with defects: "opaque"', () => {
  test("an acquire's thrown secret reaches no outlet, and its report names the node and body", async () => {
    const { runtime, finish } = await watched();
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(new Error(`could not decode ${secret}`));
          },
          { timeout: "unbounded", defects: "opaque" }
        ),
      }
    ) {}
    const caller = await errorOf(runtime.handle(Vault).read);
    expect(caller._tag).toBe("Defect");
    expectOpaque(await finish(), caller, { node: "Vault", kind: "acquire", call: null });
  });

  test("a refresh's thrown secret reaches no outlet, and its report names the node and body", async () => {
    const { runtime, finish } = await watched();
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("sealed");
          },
          { timeout: "unbounded" }
        ),
        refresh: Frond.Refresh(
          function* () {
            yield* Effect.die(new Error(`could not decode ${secret}`));
          },
          { timeout: "unbounded", defects: "opaque" }
        ),
      }
    ) {}
    const vault = runtime.handle(Vault);
    await run(vault.read);
    const caller = await errorOf(vault.refresh());
    expect(caller._tag).toBe("Defect");
    expectOpaque(await finish(), caller, { node: "Vault", kind: "call", call: "refresh" });
  });

  test("a live body's thrown secret reaches no outlet, and its report names the node and body", async () => {
    const { runtime, finish } = await watched();
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("sealed");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(
          function* () {
            yield* Effect.die(new Error(`could not decode ${secret}`));
          },
          { defects: "opaque" }
        ),
      }
    ) {}
    await run(runtime.handle(Vault).read);
    expectOpaque(await finish(), undefined, { node: "Vault", kind: "live", call: null });
  });

  test("an operation's thrown secret reaches no outlet, and its report names the node and body", async () => {
    const { runtime, finish } = await watched();
    class Room extends Frond.Node(
      { name: "Room", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("lobby");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          submit: Frond.Operation(
            function* (_ctx, password: string) {
              return yield* Effect.die(new Error(`could not decode ${password}`));
            },
            { admission: "reject", timeout: "unbounded", defects: "opaque" }
          ),
        },
      }
    ) {}
    const room = runtime.handle(Room);
    await run(room.read);
    const caller = await errorOf(room.operations.submit(secret));
    expect(caller._tag).toBe("Defect");
    expectOpaque(await finish(), caller, { node: "Room", kind: "call", call: "submit" });
  });

  test("leaves a body without the option as it was, its defect's text in its report", async () => {
    const { runtime, finish } = await watched();
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.die(new Error(`could not decode ${secret}`));
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await errorOf(runtime.handle(Vault).read);
    const { reports } = await finish();
    expect(reports[0]?.cause[0]?.message).toBe(`could not decode ${secret}`);
  });

  test("a defect a live body's finalizer raises while the runtime stops reaches no outlet", async () => {
    const { runtime, finish } = await watched();
    const started = Deferred.makeUnsafe<void>();
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("sealed");
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(
          function* () {
            yield* Effect.ensuring(
              Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
              Effect.die(new Error(`could not close ${secret}`))
            );
          },
          { defects: "opaque" }
        ),
      }
    ) {}
    await run(runtime.handle(Vault).read);
    await run(Deferred.await(started));
    const stopped = await run(Effect.exit(runtime.stop));
    const seen = await finish();
    for (const outlet of [
      textOf(seen.reports),
      textOf(seen.events),
      seen.spanText,
      textOf(seen.lines),
      textOf(stopped),
    ]) {
      expect(outlet).not.toContain(secret);
    }
    expect(seen.reports.map((report) => report.cause[0]?.message)).toEqual(["Vault.live crashed"]);
  });

  test("a call's failure the body dies with keeps the report of the node that failed", async () => {
    const { runtime, finish } = await watched();
    class Ledger extends Frond.Node(
      { name: "Ledger", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        operations: {
          poll: Frond.Operation(
            function* () {
              return yield* Effect.fail("offline");
            },
            { admission: "queue", timeout: "unbounded" }
          ),
        },
      }
    ) {}
    class Books extends Frond.Node(
      {
        name: "Books",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ ledger: Frond.Dependency.on(Ledger) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.orDie(ctx.dependencies.ledger.operations.poll());
          },
          { timeout: "unbounded", defects: "opaque" }
        ),
      }
    ) {}
    const caller = await errorOf(runtime.handle(Books).read);
    const { reports } = await finish();
    expect(reports.map((report) => report.node?.name)).toEqual(["Ledger"]);
    expect(Frond.Report.from(caller)).toBe(reports[0]);
  });
});

describe("a span the body scoped", () => {
  test("a span the body scoped receives no opaque defect text", async () => {
    const spans: Tracer.Span[] = [];
    const runtime = await Effect.runPromise(
      Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "unbounded" })
    );
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, 0));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          reserve: Frond.Operation(
            function* () {
              spans.push(yield* Effect.makeSpanScoped("reserve"));
              yield* Effect.die(new Error("private input"));
            },
            { admission: "queue", timeout: "unbounded", defects: "opaque" }
          ),
        },
      }
    ) {}
    const answer = await Frond.runEffect(runtime.handle(Vault).operations.reserve());
    await Effect.runPromise(runtime.stop);
    expect(answer._tag === "Defect" && String(answer.defect)).toBe(
      "OpaqueDefect: Vault.reserve crashed"
    );
    const ended = spans[0]?.status;
    if (ended?._tag !== "Ended" || !Exit.isFailure(ended.exit))
      throw new Error("missing failed span");
    expect(Cause.pretty(ended.exit.cause)).not.toContain("private input");
  });

  test("a span closed by the call scope receives no opaque recipe text", async () => {
    const spans: Tracer.Span[] = [];
    const runtime = await Effect.runPromise(
      Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "unbounded" })
    );
    class Vault extends Frond.Node(
      { name: "Vault", key: Frond.Key.singleton(), result: Frond.Result.type<Box<number>>() },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(Box.make(ctx.realm, 0));
          },
          { timeout: "unbounded" }
        ),
        operations: {
          reserve: Frond.Operation(
            function* (ctx) {
              spans.push(yield* Effect.makeSpanScoped("reserve"));
              yield* Frond.Journal.stage((stage) =>
                Frond.Journal.update(stage, (read, write) => {
                  if (read(ctx.result) === 0) throw new Error("private input");
                  write(ctx.result, read(ctx.result) - 1);
                })
              );
            },
            { admission: "queue", timeout: "unbounded", defects: "opaque" }
          ),
        },
      }
    ) {}
    const answer = await Frond.runEffect(runtime.handle(Vault).operations.reserve());
    await Effect.runPromise(runtime.stop);
    expect(answer._tag === "Defect" && String(answer.defect)).toBe(
      "OpaqueDefect: Vault.reserve crashed"
    );
    const ended = spans[0]?.status;
    if (ended?._tag !== "Ended" || !Exit.isFailure(ended.exit))
      throw new Error("missing failed span");
    expect(Cause.pretty(ended.exit.cause)).not.toContain("private input");
  });
});
