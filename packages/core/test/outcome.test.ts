import { describe, expect, test } from "bun:test";
import { Frond } from "../src/index";

/** What `getOrThrow` threw, or a note that it returned. */
const thrownBy = (outcome: Frond.Outcome<number, string>): unknown => {
  try {
    return { returned: Frond.Outcome.getOrThrow(outcome) };
  } catch (error) {
    return error;
  }
};

describe("Frond.Outcome.getOrThrow", () => {
  test("answers the value of a Success", () => {
    expect(Frond.Outcome.getOrThrow<number, string>({ _tag: "Success", value: 4 })).toBe(4);
  });

  test("throws an Error that carries a Failure, with its error as the cause", () => {
    const outcome: Frond.Outcome<number, string> = { _tag: "Failure", error: "broken" };
    const thrown = thrownBy(outcome);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: "FrondError", outcome, cause: "broken" });
  });

  test("throws an Error that carries a Defect, with its defect as the cause", () => {
    const defect = new Error("wiring");
    const outcome: Frond.Outcome<number, string> = { _tag: "Defect", defect };
    const thrown = thrownBy(outcome);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: "FrondError", outcome, message: "Defect", cause: defect });
  });

  test("throws an Error that carries an Interrupted, naming its reason", () => {
    const outcome: Frond.Outcome<number, string> = { _tag: "Interrupted", reason: "Stopped" };
    const thrown = thrownBy(outcome);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: "FrondError", outcome, message: "Interrupted: Stopped" });
  });
});

/** Whether two types are the same type, for a check the compiler makes. */
type Exactly<Actual, Expected> =
  (<Probe>() => Probe extends Actual ? 1 : 2) extends <Probe>() => Probe extends Expected ? 1 : 2
    ? true
    : false;

/** An outcome typed as its whole union, so a `const` holding it is not narrowed to its member. */
const outcome = <A, E>(answer: Frond.Outcome<A, E>): Frond.Outcome<A, E> => answer;

describe("Frond.Outcome.all", () => {
  const seats = outcome<number, "full">({ _tag: "Success", value: 4 });
  const chairs = outcome<number, "full">({ _tag: "Success", value: 2 });
  const desk = outcome<string, "closed">({ _tag: "Success", value: "north" });
  const full = outcome<number, "full">({ _tag: "Failure", error: "full" });
  const closed = outcome<string, "closed">({ _tag: "Failure", error: "closed" });
  const died = outcome<number, "full">({ _tag: "Defect", defect: new Error("wiring") });
  const stopped = outcome<string, "closed">({ _tag: "Interrupted", reason: "Stopped" });

  test("a tuple of successes answers a Success of their values, by position", () => {
    const all = Frond.Outcome.all([seats, desk]);
    const typed: Exactly<
      typeof all,
      Frond.Outcome<readonly [number, string], "full" | "closed">
    > = true;
    expect(typed).toBe(true);
    expect(all).toEqual({ _tag: "Success", value: [4, "north"] });
  });

  test("an array answers a Success of an array of its values", () => {
    const list: ReadonlyArray<Frond.Outcome<number, "full">> = [seats, chairs];
    const all = Frond.Outcome.all(list);
    const typed: Exactly<typeof all, Frond.Outcome<ReadonlyArray<number>, "full">> = true;
    expect(typed).toBe(true);
    expect(all).toEqual({ _tag: "Success", value: [4, 2] });
  });

  test("any iterable answers as an array, in iteration order", () => {
    const set: ReadonlySet<Frond.Outcome<number, "full">> = new Set([seats, chairs]);
    const all = Frond.Outcome.all(set);
    const typed: Exactly<typeof all, Frond.Outcome<ReadonlyArray<number>, "full">> = true;
    expect(typed).toBe(true);
    expect(all).toEqual({ _tag: "Success", value: [4, 2] });
  });

  test("a record of successes answers a Success of the same keys", () => {
    const all = Frond.Outcome.all({ seats, desk });
    const typed: Exactly<
      typeof all,
      Frond.Outcome<{ readonly seats: number; readonly desk: string }, "full" | "closed">
    > = true;
    expect(typed).toBe(true);
    expect(all).toEqual({ _tag: "Success", value: { seats: 4, desk: "north" } });
  });

  test("answers the first outcome that is not a Success, in input order, whatever its tag", () => {
    expect<unknown>(Frond.Outcome.all([seats, closed, full])).toBe(closed);
    expect<unknown>(Frond.Outcome.all([died, closed])).toBe(died);
    expect<unknown>(Frond.Outcome.all([desk, stopped, died])).toBe(stopped);
    expect<unknown>(Frond.Outcome.all(new Set([seats, full, died]))).toBe(full);
  });

  test("stops at an iterable's first outcome that is not a Success, reading no further", () => {
    let read = 0;
    function* answers() {
      read += 1;
      yield seats;
      read += 1;
      yield full;
      throw new Error("read past the first failure");
    }
    expect<unknown>(Frond.Outcome.all(answers())).toBe(full);
    expect(read).toBe(2);
  });

  test("a record answers its first outcome that is not a Success, in key order", () => {
    expect<unknown>(Frond.Outcome.all({ seats, desk: stopped, chairs: full })).toBe(stopped);
    expect<unknown>(Frond.Outcome.all({ chairs: full, desk: stopped })).toBe(full);
  });

  test("empty input answers a Success of the same empty shape", () => {
    expect(Frond.Outcome.all([])).toEqual({ _tag: "Success", value: [] });
    expect(Frond.Outcome.all({})).toEqual({ _tag: "Success", value: {} });
  });

  test("takes outcomes, and one argument only", () => {
    // Compiled, never run: the refusal is the compiler's.
    const refused = () =>
      // @ts-expect-error a value that is not an outcome is refused
      Frond.Outcome.all([1, 2]);
    expect(typeof refused).toBe("function");
    const oneArgument: Exactly<Parameters<typeof Frond.Outcome.all>["length"], 1> = true;
    expect(oneArgument).toBe(true);
  });
});
