import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Effect, Exit, Schema } from "effect";
import { operationInputs } from "../../src/adapter";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { host, run } from "./runtimeTestFixtures";

// What a call that a misuse refuses died of: a refused input is the author's mistake, as an
// undeclared operation is, so it dies where it was made instead of answering a `ReadError`.
const deathOf = async (effect: Effect.Effect<unknown, unknown>): Promise<unknown> => {
  const exit = await Effect.runPromise(Effect.exit(effect));
  return Exit.isFailure(exit) && Cause.hasDies(exit.cause) ? Cause.squash(exit.cause) : undefined;
};

const Payment = Schema.Struct({
  amount: Schema.Number.check(Schema.isGreaterThan(0)),
  currency: Schema.Literals(["EUR", "USD"]),
});

const makeTill = (seen: Array<unknown>) =>
  class Till extends Frond.Node(
    {
      name: "Till",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ readonly open: boolean }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ open: true });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        // The parameter is left unannotated: the schema types it.
        pay: Frond.Operation(
          function* (_ctx, payment) {
            seen.push(payment);
            return yield* Effect.succeed(`${payment.amount} ${payment.currency}`);
          },
          { admission: "queue", timeout: "unbounded", input: Payment }
        ),
        close: Frond.Operation(
          function* () {
            yield* Effect.void;
          },
          { admission: "queue", timeout: "unbounded" }
        ),
      },
    }
  ) {};

describe("an operation's input schema", () => {
  test("types the body's input, and a call that matches it runs", async () => {
    const seen: Array<unknown> = [];
    const Till = makeTill(seen);
    const { runtime, failures } = host();
    const till = runtime.handle(Till);
    expect(await run(till.operations.pay({ amount: 5, currency: "EUR" }))).toBe("5 EUR");
    expect(seen).toEqual([{ amount: 5, currency: "EUR" }]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a call the schema's checks refuse dies before the body runs", async () => {
    const seen: Array<unknown> = [];
    const Till = makeTill(seen);
    const { runtime } = host();
    const till = runtime.handle(Till);
    const defect = await deathOf(till.operations.pay({ amount: -1, currency: "EUR" }));
    expect(String(defect)).toContain("Till.pay");
    expect(seen).toEqual([]);
    await run(runtime.stop);
  });

  test("a call made after stop began answers Stopped, even with an input its schema refuses", async () => {
    const Till = makeTill([]);
    const { runtime } = host();
    const till = runtime.handle(Till);
    await run(runtime.stop);
    const exit = await Effect.runPromise(
      Effect.exit(till.operations.pay({ amount: -1, currency: "EUR" }))
    );
    expect(exit).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
  });

  test("an operation keeps its schema, and one declared without has none", () => {
    const inputs = operationInputs(makeTill([]));
    expect([...inputs.keys()]).toEqual(["pay", "close"]);
    expect(inputs.get("pay")).toBe(Payment);
    expect(inputs.get("close")).toBeUndefined();
  });
});

describe("a workflow's input schema", () => {
  const Charge = Frond.Workflow.define({
    name: "Charge",
    input: Payment,
    program: (_runtime, payment) => Effect.succeed(payment.amount * 2),
    recover: () => Effect.void,
  });

  test("types the program's input, and a run that matches it runs", async () => {
    const { runtime } = host();
    expect(await run(runtime.workflow(Charge, { amount: 4, currency: "USD" }))).toBe(8);
    expect(Charge.input).toBe(Payment);
    await run(runtime.stop);
  });

  test("a run the schema's checks refuse dies before the program starts", async () => {
    let recovered = 0;
    const Counted = Frond.Workflow.define({
      name: "Counted",
      input: Payment,
      program: () => Effect.succeed(1),
      recover: () =>
        Effect.sync(() => {
          recovered += 1;
        }),
    });
    const { runtime } = host();
    const defect = await deathOf(runtime.workflow(Counted, { amount: 0, currency: "USD" }));
    expect(String(defect)).toContain("workflow Counted");
    expect(recovered).toBe(0);
    await run(runtime.stop);
  });

  test("a run started after stop began answers Stopped, even with an input its schema refuses", async () => {
    const { runtime } = host();
    await run(runtime.stop);
    const exit = await Effect.runPromise(
      Effect.exit(runtime.workflow(Charge, { amount: 0, currency: "USD" }))
    );
    expect(exit).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
  });
});

// Compile-time checks only; never run.
export const typed = () => {
  const Till = makeTill([]);
  const calls = Effect.flatMap(
    Frond.Runtime.start({ closeTimeout: "unbounded", realm: Realm.make() }),
    (runtime) => {
      const till = runtime.handle(Till);
      const paid: Effect.Effect<string, Frond.ReadError> = till.operations.pay({
        amount: 1,
        currency: "USD",
      });
      // @ts-expect-error a currency the schema does not allow
      // @effect-diagnostics-next-line floatingEffect:off
      till.operations.pay({ amount: 1, currency: "GBP" });
      return paid;
    }
  );
  Frond.Node(
    {
      name: "Disagrees",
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
        pay: Frond.Operation(
          function* (_ctx, _payment: string) {
            yield* Effect.void;
          },
          // @ts-expect-error a schema whose type is not the body's input
          { admission: "queue", timeout: "unbounded", input: Payment }
        ),
      },
    }
  );
  Frond.Workflow.define({
    name: "Disagrees",
    // @ts-expect-error a schema whose type is not the program's input
    input: Payment,
    program: (_runtime, _payment: string) => Effect.void,
    recover: () => Effect.void,
  });
  return calls;
};

/** True when `X` and `Y` are the same type, false otherwise. */
type Same<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

const holds = <_ extends true>(): true => true;

// Four operations, one per way a body and a schema meet: the schema types the call whether or not
// the body takes the parameter, and without a schema the body's own parameter types it.
class Bell extends Frond.Node(
  { name: "Bell", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(0);
      },
      { timeout: "unbounded" }
    ),
    operations: {
      ignores: Frond.Operation(
        function* () {
          yield* Effect.void;
        },
        { admission: "queue", timeout: "unbounded", input: Schema.String }
      ),
      uses: Frond.Operation(
        function* (_ctx, tone) {
          return yield* Effect.succeed(tone.length);
        },
        { admission: "queue", timeout: "unbounded", input: Schema.String }
      ),
      optional: Frond.Operation(
        function* (_ctx, tone) {
          return yield* Effect.succeed(tone ?? "default");
        },
        { admission: "queue", timeout: "unbounded", input: Schema.UndefinedOr(Schema.String) }
      ),
      unchecked: Frond.Operation(
        function* (_ctx, times: number) {
          return yield* Effect.succeed(times);
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

// A fake whose body takes the input fits an original whose body ignores it: both take a string.
class FakeBell extends Frond.Node(
  { name: "FakeBell", key: Frond.Key.singleton(), result: Frond.Result.type<number>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed(1);
      },
      { timeout: "unbounded" }
    ),
    operations: {
      ignores: Frond.Operation(
        function* (_ctx, _tone: string) {
          yield* Effect.void;
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      uses: Frond.Operation(
        function* (_ctx, tone: string) {
          return yield* Effect.succeed(tone.length + 1);
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      optional: Frond.Operation(
        function* (_ctx, tone: string | undefined) {
          return yield* Effect.succeed(tone ?? "fake");
        },
        { admission: "queue", timeout: "unbounded" }
      ),
      unchecked: Frond.Operation(
        function* (_ctx, times: number) {
          return yield* Effect.succeed(times);
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

describe("a call's input when the operation declares a schema", () => {
  test("is the schema's, whether or not the body takes the parameter", () => {
    expect(holds<Same<Frond.OperationInput<typeof Bell, "ignores">, string>>()).toBe(true);
    expect(holds<Same<Frond.OperationInput<typeof Bell, "uses">, string>>()).toBe(true);
    expect(holds<Same<Frond.OperationInput<typeof Bell, "optional">, string | undefined>>()).toBe(
      true
    );
    expect(holds<Same<Frond.OperationInput<typeof Bell, "unchecked">, number>>()).toBe(true);
    expect(holds<Same<Frond.OperationOutput<typeof Bell, "ignores">, void>>()).toBe(true);
    expect(holds<Same<Frond.OperationOutput<typeof Bell, "uses">, number>>()).toBe(true);
  });

  test("a body that ignores its input is called with it, and runs", async () => {
    const { runtime, failures } = host();
    const bell = runtime.handle(Bell);
    await run(bell.operations.ignores("ding"));
    expect(await run(bell.operations.uses("dong"))).toBe(4);
    expect(await run(bell.operations.optional())).toBe("default");
    expect(await run(bell.operations.unchecked(3))).toBe(3);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a fake whose body takes the input replaces an original whose body ignores it", async () => {
    await using runtime = await run(Testing.start({ replace: [Testing.replace(Bell, FakeBell)] }));
    expect(await run(runtime.handle(Bell).operations.uses("dong"))).toBe(5);
  });
});

// Compile-time checks only; never run.
export const callShapes = (runtime: Frond.Runtime, bell = runtime.handle(Bell)) => [
  // @ts-expect-error the schema's input is required, though the body ignores it
  bell.operations.ignores(),
  // @ts-expect-error an input the schema does not type
  bell.operations.ignores(1),
  // @ts-expect-error the schema's input is required
  bell.operations.uses(),
  bell.operations.optional(undefined),
  // @ts-expect-error the body's own parameter types the input without a schema
  bell.operations.unchecked("3"),
];

// A workflow's program that leaves its input out still takes the schema's input.
const Ring = Frond.Workflow.define({
  name: "Ring",
  input: Schema.String,
  program: () => Effect.void,
  recover: () => Effect.void,
});

export const workflowShapes = (runtime: Frond.Runtime) => [
  runtime.workflow(Ring, "ding"),
  // @ts-expect-error the schema's input is required, though the program ignores it
  runtime.workflow(Ring),
  // @ts-expect-error an input the schema does not type
  runtime.workflow(Ring, 1),
];
