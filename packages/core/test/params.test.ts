import { describe, expect, test } from "bun:test";
import { canonicalOf } from "../src/key";

const first = canonicalOf("params", { page: 1, filter: "all" });

describe("params", () => {
  test("compare by value, whatever order their fields were written in", () => {
    expect(canonicalOf("params", { filter: "all", page: 1 }).text).toBe(first.text);
    expect(Object.isFrozen(first.value)).toBe(true);
  });

  test("leave out a field set to undefined, so it compares as a field never written", () => {
    const unset = canonicalOf("params", { page: 1, filter: undefined });
    expect(unset.text).toBe(canonicalOf("params", { page: 1 }).text);
    expect(unset.text).not.toBe(first.text);
  });

  test("are copied when they are taken, so a later write to them changes nothing", () => {
    const fields = { page: 1, filter: "open" };
    const taken = canonicalOf("params", fields);
    fields.filter = "closed";
    expect(taken.value).toEqual({ page: 1, filter: "open" });
  });

  test("are a plain object of plain data", () => {
    expect(() => canonicalOf("params", 1)).toThrow(
      new TypeError("frond: node params are a plain object, but params is a number")
    );
    expect(() => canonicalOf("params", [1])).toThrow(
      new TypeError("frond: node params are a plain object, but params is an array")
    );
    expect(() => canonicalOf("params", { at: new Date(0) })).toThrow(
      new TypeError("frond: node params hold only plain data, but params.at is a Date")
    );
    expect(() => canonicalOf("params", { page: Number.NaN })).toThrow(
      new TypeError("frond: node params hold only plain data, but params.page is NaN")
    );
    expect(() => canonicalOf("params", { words: "a b".match(/\w/) })).toThrow(
      new TypeError(
        "frond: node params hold only plain data, but params.words is an array with a field beyond its elements"
      )
    );
  });
});
