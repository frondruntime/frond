// `Frond.fromPromise`: a promise call entering a body as an Effect whose rejection or synchronous
// throw fails with a `PromiseError` of the caller's tag.
import { describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { Frond } from "../src/index";
import { errorOf, host, run } from "./runtime/runtimeTestFixtures";

const never = (signals: Array<AbortSignal>) => (signal: AbortSignal) => {
  signals.push(signal);
  return new Promise<string>(() => undefined);
};

describe("Frond.fromPromise", () => {
  test("answers the promise's value", async () => {
    expect(await run(Frond.fromPromise("LoadProfile", () => Promise.resolve("ann")))).toBe("ann");
  });

  test("a rejection fails with a PromiseError of the tag, its message the tag, its cause the rejection", async () => {
    const rejection = new Error("offline");
    const error = await run(
      Effect.flip(Frond.fromPromise("LoadProfile", () => Promise.reject(rejection)))
    );
    expect(error._tag).toBe("LoadProfile");
    expect(error.message).toBe("LoadProfile");
    expect(error.cause).toBe(rejection);
    expect(error).toBeInstanceOf(Frond.PromiseError);
    expect(error).toBeInstanceOf(Error);
  });

  test("a synchronous throw fails the same way", async () => {
    const thrown = new Error("bad url");
    const error = await run(
      Effect.flip(
        Frond.fromPromise("LoadProfile", (): Promise<string> => {
          throw thrown;
        })
      )
    );
    expect(error._tag).toBe("LoadProfile");
    expect(error.cause).toBe(thrown);
  });

  test("Effect.catchTag reads the tag", async () => {
    const recovered = Frond.fromPromise("LoadProfile", () => Promise.reject("offline")).pipe(
      Effect.catchTag("LoadProfile", (error) => Effect.succeed(`recovered from ${error.cause}`))
    );
    expect(await run(recovered)).toBe("recovered from offline");
  });

  test("interruption aborts run's signal", async () => {
    const signals: Array<AbortSignal> = [];
    const fiber = Effect.runFork(Frond.fromPromise("LoadProfile", never(signals)));
    await run(Effect.yieldNow);
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);
    await run(Fiber.interrupt(fiber));
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  test("a rest-parameter function, whose length is 0, is handed the signal too", async () => {
    const signals: Array<AbortSignal> = [];
    const forward = (...args: [AbortSignal]) => never(signals)(...args);
    const fiber = Effect.runFork(Frond.fromPromise("LoadProfile", forward));
    await run(Effect.yieldNow);
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);
    await run(Fiber.interrupt(fiber));
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  test("an operation's failures entry is keyed by the tag, and the report walks the rejection as a cause", async () => {
    class Profile extends Frond.Node(
      {
        name: "Profile",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("ann");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* () {
              return yield* Frond.fromPromise("SaveProfile", () =>
                Promise.reject(new Error("offline"))
              );
            },
            {
              timeout: "unbounded",
              admission: "queue",
              failures: { SaveProfile: { recovery: "retry", report: "report" } },
            }
          ),
        },
      }
    ) {}
    const { runtime } = host();
    const profile = runtime.handle(Profile);
    await run(profile.read);
    const error = await errorOf(profile.operations.save());
    const report = Frond.Report.from(error);
    expect(report?.code).toBe("SaveProfile");
    expect(report?.recovery).toBe("retry");
    expect(report?.cause.map((entry) => entry.name)).toEqual(["SaveProfile", "Error"]);
    expect(report?.cause[1]?.message).toBe("offline");
  });

  test("only fromPromise builds a PromiseError", () => {
    // @ts-expect-error The constructor is private.
    const build = () => new Frond.PromiseError("LoadProfile", undefined);
    expect(typeof build).toBe("function");
  });
});
