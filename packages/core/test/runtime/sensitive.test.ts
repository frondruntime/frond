// A `Frond.Sensitive` value carried through the runtime: what the events and a failure report
// carry of it. Events carry no input, failure or defect, and a report carries a failure's listed
// plain fields and its message, so a sealed value reaches either only as text it printed, which is
// `<redacted>`.
import { describe, expect, test } from "bun:test";
import { Data, Effect, Fiber, Stream } from "effect";
import { Frond } from "../../src/index";
import { errorOf, host, run } from "./runtimeTestFixtures";

const secret = "secret-token-1234";

class SignInRefused extends Data.TaggedError("SignInRefused")<{
  readonly sealed: Frond.Sensitive<string>;
  readonly note: string;
}> {}

class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ user: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ user: "ada" });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      signIn: Frond.Operation(
        function* (_ctx, token: Frond.Sensitive<string>) {
          return yield* Frond.Failure.classify(
            new SignInRefused({ sealed: token, note: `refused ${token}` }),
            {
              SignInRefused: {
                recovery: "terminal",
                report: "report",
                fields: ["sealed", "note"],
              },
            }
          );
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      crash: Frond.Operation(
        function* (_ctx, token: Frond.Sensitive<string>) {
          return yield* Effect.die(new Error(`could not sign in with ${token}`));
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

const reportOf = (error: Frond.ReadError): Frond.Report => {
  const report = Frond.Report.from(error);
  if (report === undefined) {
    throw new Error("no report filed");
  }
  return report;
};

describe("a Frond.Sensitive value passed through the runtime", () => {
  test("reaches no event, and a report and its exports only as <redacted>", async () => {
    const { runtime, failures } = host();
    const recording = Effect.runSync(
      Effect.forkDetach(Stream.runCollect(runtime.events), { startImmediately: true })
    );
    const session = runtime.handle(Session);
    await run(session.read);
    const refused = reportOf(
      await errorOf(session.operations.signIn(Frond.Sensitive.seal(secret)))
    );
    const died = reportOf(await errorOf(session.operations.crash(Frond.Sensitive.seal(secret))));
    await run(runtime.stop);
    const events = await run(Fiber.join(recording));

    expect(events).toContainEqual(
      expect.objectContaining({ _tag: "CallEnded", call: "signIn", end: "Failure" })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ _tag: "CallEnded", call: "crash", end: "Defect" })
    );
    expect(JSON.stringify(events)).not.toContain(secret);

    // A listed field holding the sealed value is an object, so it is never a field, though its
    // name is no credential's; a string field built from it holds what it printed.
    expect(refused.cause[0]?.fields).toEqual({ note: "refused <redacted>" });
    expect(died.cause[0]?.message).toBe("could not sign in with <redacted>");
    for (const report of [refused, died]) {
      expect(JSON.stringify(report)).not.toContain(secret);
      const error = Frond.Report.toError(report);
      expect(`${error.name} ${error.message} ${error.stack}`).not.toContain(secret);
      expect(JSON.stringify(Frond.Report.tags(report))).not.toContain(secret);
    }
    expect(failures).toEqual([]);
  });

  test("is refused as a key, so an event's key text never holds one", () => {
    const { runtime } = host();
    // A key type that holds a sealed value does not compile, so the value is passed as a string.
    const sealed = Frond.Sensitive.seal(secret) as unknown as string;
    class Vault extends Frond.Node(
      {
        name: "Vault",
        key: Frond.Key.structure<{ readonly token: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("vault");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(() => runtime.handle(Vault, { token: sealed })).toThrow(TypeError);
  });
});
