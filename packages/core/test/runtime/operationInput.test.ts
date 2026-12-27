import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Cause, Effect, Exit, Schema } from "effect";
import { operationInputs } from "../../src/adapter";
import { Frond } from "../../src/index";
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
