import { describe, expect, test } from "bun:test";
import { encode } from "../src/encoder";
import { encodeAt, resolvePolicy } from "../src/policy";
import * as Protocol from "../src/protocol";

describe("the value policy", () => {
  test("has full alone so far, and answers a request at most at the ceiling", () => {
    expect(Protocol.valuePolicies).toStrictEqual(["full"]);
    for (const requested of Protocol.valuePolicies) {
      for (const ceiling of Protocol.valuePolicies) {
        const resolved = resolvePolicy(requested, ceiling);
        expect(Protocol.valuePolicies.indexOf(resolved)).toBeLessThanOrEqual(
          Math.min(
            Protocol.valuePolicies.indexOf(requested),
            Protocol.valuePolicies.indexOf(ceiling)
          )
        );
      }
    }
  });

  test("encodes at full as encode does", () => {
    const value = { seats: 4, at: new Date(0), tags: new Set(["a"]) };
    expect(encodeAt("full", value, {})).toStrictEqual(encode(value));
  });
});
