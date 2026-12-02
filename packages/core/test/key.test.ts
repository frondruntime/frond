import { describe, expect, test } from "bun:test";
import { canonicalOf, keyText } from "../src/key";

describe("a key's canonical form", () => {
  test("ignores field order, and treats an undefined field as absent", () => {
    const first = canonicalOf("key", { shopId: "a", region: "eu", note: undefined });
    const second = canonicalOf("key", { region: "eu", shopId: "a" });
    expect(first.text).toBe(second.text);
    expect(first.value).toEqual({ region: "eu", shopId: "a" });
    expect(Object.keys(first.value as object)).toEqual(["region", "shopId"]);
  });

  test("keeps apart what plain data keeps apart", () => {
    const texts = [
      canonicalOf("key", "1"),
      canonicalOf("key", 1),
      canonicalOf("key", true),
      canonicalOf("key", null),
      canonicalOf("key", [1, 2]),
      canonicalOf("key", [2, 1]),
      canonicalOf("key", { id: 1 }),
      canonicalOf("key", { id: "1" }),
      canonicalOf("key", { id: null }),
      canonicalOf("key", {}),
      canonicalOf("key", []),
      canonicalOf("key", { list: [{ id: 1 }] }),
      canonicalOf("key", { list: [{ id: 2 }] }),
    ].map((each) => each.text);
    expect(new Set(texts).size).toBe(texts.length);
  });

  test("keeps an undefined array element, apart from null and from a shorter array", () => {
    const open = canonicalOf("key", { range: [1, undefined] });
    expect(open.value).toEqual({ range: [1, undefined] });
    expect((open.value as { readonly range: ReadonlyArray<unknown> }).range).toHaveLength(2);
    expect(keyText(open.value)).toBe(open.text);
    const others = [
      keyText({ range: [1, null] }),
      keyText({ range: [1] }),
      keyText({ range: [1, "undefined"] }),
    ];
    expect(others).not.toContain(open.text);
  });

  test("reads -0 as 0, as plain data does", () => {
    expect(canonicalOf("key", { at: -0 }).text).toBe(canonicalOf("key", { at: 0 }).text);
  });

  test("answers a frozen copy, so a later write to the caller's object changes nothing", () => {
    const given = { shop: { id: "a" }, tags: ["x"] };
    const { value, text } = canonicalOf("key", given);
    given.shop.id = "b";
    given.tags.push("y");
    expect(value).toEqual({ shop: { id: "a" }, tags: ["x"] });
    expect(Object.isFrozen(value)).toBe(true);
    const copied = value as { readonly shop: object; readonly tags: ReadonlyArray<string> };
    expect(Object.isFrozen(copied.shop)).toBe(true);
    expect(Object.isFrozen(copied.tags)).toBe(true);
    expect(canonicalOf("key", { shop: { id: "a" }, tags: ["x"] }).text).toBe(text);
  });

  test("takes its text from the data its frozen copy holds, even from a getter", () => {
    let reads = 0;
    const counting = {
      get page() {
        reads += 1;
        return reads;
      },
    };
    const { text, value } = canonicalOf("input", counting);
    expect(canonicalOf("input", value).text).toBe(text);
  });

  test("accepts an object with no prototype", () => {
    const bare = Object.assign(Object.create(null) as object, { id: "a" });
    expect(canonicalOf("key", bare).text).toBe(canonicalOf("key", { id: "a" }).text);
  });

  test("names the same text from the key and from its frozen copy, whatever its field names", () => {
    const keys: ReadonlyArray<unknown> = [
      { b: 1, 10: 2, 2: 3, a: [{ 1: "x", z: "y" }] },
      JSON.parse('{"__proto__": {"id": "a"}, "other": 1}'),
      { 'quote"d': 1, "line\nbreak": 2, "": 3 },
    ];
    for (const key of keys) {
      const canonical = canonicalOf("key", key);
      expect(keyText(key)).toBe(canonical.text);
      expect(keyText(canonical.value)).toBe(canonical.text);
    }
  });

  test("accepts one object held twice side by side, which is no cycle", () => {
    const shop = { id: "a" };
    expect(keyText({ from: shop, to: shop })).toBe(keyText({ from: { id: "a" }, to: { id: "a" } }));
  });

  test("refuses an array with a field beyond its elements, which a copy by index would drop", () => {
    const match = /(?<year>\d+)/.exec("in 2026");
    const tag = (strings: TemplateStringsArray, ..._values: ReadonlyArray<unknown>) => strings;
    const pages = Object.assign([1, 2], {
      *[Symbol.iterator]() {
        yield 9;
      },
    });
    const refused: ReadonlyArray<readonly [unknown, string]> = [
      [{ match }, "key.match"],
      [{ parts: tag`a${1}b` }, "key.parts"],
      [{ pages }, "key.pages"],
      [{ list: Object.assign([1], { note: "x" }) }, "key.list"],
    ];
    for (const [key, where] of refused) {
      expect(() => canonicalOf("key", key)).toThrow(
        new TypeError(
          `frond: a node key holds only plain data, but ${where} is an array with a field beyond its elements`
        )
      );
    }
  });

  test("refuses what is not plain data with a TypeError naming where it sits", () => {
    class Shop {
      readonly id = "a";
    }
    // An array with nothing at index 0, which `JSON.stringify` would write as `null`.
    const holed: Array<number> = [];
    holed[1] = 1;
    const refused: ReadonlyArray<readonly [unknown, string]> = [
      [new Date(0), "key"],
      [{ at: new Date(0) }, "key.at"],
      [new Map(), "key"],
      [{ shop: new Shop() }, "key.shop"],
      [{ list: holed }, "key.list[0]"],
      [{ count: Number.NaN }, "key.count"],
      [{ count: Number.POSITIVE_INFINITY }, "key.count"],
      [{ big: 1n }, "key.big"],
      [{ run: () => 1 }, "key.run"],
      [{ tag: Symbol("tag") }, "key.tag"],
      [undefined, "key"],
    ];
    for (const [key, where] of refused) {
      expect(() => canonicalOf("key", key)).toThrow(TypeError);
      expect(() => canonicalOf("key", key)).toThrow(where);
    }
  });
});
