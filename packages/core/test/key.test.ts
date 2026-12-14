import { describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { canonicalOf, keyDepthLimit, keyText, keyTextLimit, plainText } from "../src/key";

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

  test("refuses an object with a field that is not enumerable, which neither text nor copy holds", () => {
    const hidden = Object.defineProperty({ id: "a" }, "secret", { value: "s", enumerable: false });
    expect(() => canonicalOf("key", { shop: hidden })).toThrow(
      "frond: a node key holds only plain data, but key.shop is an object with a field that is " +
        "not enumerable"
    );
    // The same walk serves params, which refuse it, and an operation's input, which takes such a
    // value as the caller's own instead.
    expect(() => plainText("params", { filter: hidden })).toThrow("params.filter");
  });

  test("refuses a key nested deeper than its limit, naming where", () => {
    let deep: unknown = "leaf";
    for (let level = 0; level < keyDepthLimit; level += 1) {
      deep = { next: deep };
    }
    expect(keyText(deep)).toStartWith('{"next":');
    expect(() => keyText({ next: deep })).toThrow(
      `frond: a node key holds at most ${keyDepthLimit} levels of arrays and objects, but key${".next".repeat(keyDepthLimit)} is deeper`
    );
    // Far deeper than the limit is refused the same way, not by the stack.
    let deeper: unknown = [];
    for (let level = 0; level < 20_000; level += 1) {
      deeper = [deeper];
    }
    expect(() => keyText(deeper)).toThrow(TypeError);
    // Params keep no depth limit of their own.
    expect(plainText("params", { deep: { next: deep } })).toStartWith('{"deep":');
  });

  test("refuses a key whose text is longer than its limit", () => {
    const fits = "a".repeat(keyTextLimit - 2);
    expect(keyText(fits)).toHaveLength(keyTextLimit);
    expect(() => keyText(`${fits}a`)).toThrow(
      `frond: a node key's text is at most ${keyTextLimit} characters, but key's is ${keyTextLimit + 1}`
    );
    // Params and input keep no length limit.
    expect(plainText("params", { text: "a".repeat(keyTextLimit * 2) })).toHaveLength(
      keyTextLimit * 2 + 11
    );
  });

  test("names an object or an array from another realm, and one that inherits from another", () => {
    const foreign = runInNewContext("({ object: { id: 'a' }, array: [1] })") as {
      readonly object: object;
      readonly array: ReadonlyArray<number>;
    };
    expect(() => keyText({ shop: foreign.object })).toThrow(
      "key.shop is an object from another realm"
    );
    expect(() => keyText({ list: foreign.array })).toThrow(
      "key.list is an array from another realm or with another prototype"
    );
    expect(() => keyText({ shop: Object.create({ id: "a" }) })).toThrow(
      "key.shop is an object that inherits from another object"
    );
    class Item {
      readonly id = "a";
    }
    expect(() => keyText({ item: new Item() })).toThrow("key.item is an Item");
    class User {
      readonly id = "a";
    }
    expect(() => keyText({ user: new User() })).toThrow("key.user is a User");
  });
});
