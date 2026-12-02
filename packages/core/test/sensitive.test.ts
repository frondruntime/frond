import { describe, expect, test } from "bun:test";
import { Frond } from "../src/index";

describe("Frond.Sensitive", () => {
  test("a sealed value prints redacted as a string and in JSON", () => {
    const token = Frond.Sensitive.seal("secret-token");
    expect(String(token)).toBe("<redacted>");
    expect(JSON.stringify({ token })).toBe('{"token":"<redacted>"}');
  });

  test("unseal answers the value that was sealed", () => {
    const value = { user: "ada" };
    expect(Frond.Sensitive.unseal(Frond.Sensitive.seal(value))).toBe(value);
  });

  test("after a wipe, unseal throws instead of answering undefined", () => {
    const token = Frond.Sensitive.seal("secret-token");
    expect(Frond.Sensitive.wipe(token)).toBe(true);
    expect(() => Frond.Sensitive.unseal(token)).toThrow("wiped");
    expect(Frond.Sensitive.wipe(token)).toBe(false);
  });

  test("isSealed tells a sealed value from a plain one", () => {
    expect(Frond.Sensitive.isSealed(Frond.Sensitive.seal("secret-token"))).toBe(true);
    expect(Frond.Sensitive.isSealed("secret-token")).toBe(false);
    expect(Frond.Sensitive.isSealed(null)).toBe(false);
  });
});
