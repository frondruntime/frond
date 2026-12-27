import { describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Atom, Box, Collection, Computed, Model, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { encode, encodeSources } from "../src/encoder";

/** What `JSON.stringify` then `JSON.parse` make of a value. */
const throughJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("encode", () => {
  test("shows a replaced node's dependencies as unreadable, and the rest of its instance", async () => {
    class Env extends Frond.Node(
      { name: "Env", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("env");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Client extends Frond.Node(
      {
        name: "Client",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ env: Frond.Dependency.on(Env) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.env.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await Effect.runPromise(
      Testing.start({ replace: [Testing.ready(Client, () => "ready")] })
    );
    const instance = await Effect.runPromise(runtime.handle(Client).read);

    expect(encode(instance, { realm: runtime.realm })).toMatchObject({
      name: "Client",
      dependencies: { _tag: "EncodedUnreadable" },
      result: "ready",
    });
  });

  test("follows each source's path, and tells the kinds apart", () => {
    const realm = Realm.make();
    const $count = Box.make(realm, 1);
    const rows = Collection.make<string, { id: string; $done: Box<boolean> }>(realm, {
      keyOf: (row) => row.id,
    });
    Realm.update(realm, (_read, write) => {
      write.upsert(rows, { id: "b", $done: Box.make(realm, false) });
    });
    const value = {
      $count,
      $double: Computed.make(realm, (read) => read($count) * 2),
      atom: Atom.make(realm),
      list: [$count],
      rows,
    };
    expect(encodeSources(value, { realm })).toMatchObject({
      $count: { kind: "box", path: "$count", value: 1 },
      $double: { kind: "computed", value: 2 },
      atom: { kind: "atom" },
      list: [{ kind: "box", path: "list[0]" }],
      rows: { kind: "collection", value: [{ id: "b", $done: { path: "rows[b].$done" } }] },
    });
  });

  test("shows where in the value each source a computed value read stands", () => {
    const realm = Realm.make();
    // Two unnamed boxes and two that share a name, which names alone cannot tell apart.
    const $first = Box.make(realm, 1);
    const $second = Box.make(realm, 2);
    const $left = Box.make(realm, 3, { name: "seats" });
    const $right = Box.make(realm, 4, { name: "seats" });
    const $outside = Box.make(realm, 5);
    const rows = Collection.make(realm, { keyOf: (row: { readonly id: string }) => row.id });
    Realm.update(realm, (_read, write) => {
      write.upsert(rows, { id: "a" });
    });
    // Each computed value comes before what it reads, so it is written before them.
    const value = {
      $sum: Computed.make(realm, (read) => read($second) + read($first)),
      $seats: Computed.make(realm, (read) => read($right) - read($left)),
      $hidden: Computed.make(realm, (read) => read($outside) + read($first)),
      $count: Computed.make(realm, (read) => read(rows.rows).length),
      nested: { $first, $second, list: [$left, $right] },
      rows,
    };
    expect(encodeSources(value, { realm })).toMatchObject({
      $sum: {
        dependencies: ["<anonymous>", "<anonymous>"],
        dependencyPaths: ["nested.$second", "nested.$first"],
      },
      $seats: {
        dependencies: ["seats", "seats"],
        dependencyPaths: ["nested.list[1]", "nested.list[0]"],
      },
      $hidden: { dependencyPaths: [null, "nested.$first"] },
      $count: { dependencyPaths: ["rows"] },
      nested: { $first: { dependencyPaths: [] } },
    });
  });

  test("leaves the plain read without dependency paths", () => {
    const realm = Realm.make();
    const $count = Box.make(realm, 1);
    expect(
      encode({ $count, $double: Computed.make(realm, (read) => read($count) * 2) }, { realm })
    ).toStrictEqual({ $count: 1, $double: 2 });
  });

  test("writes the realm a model holds as a marker", () => {
    const realm = Realm.make();
    class Cart extends Model.Class {
      readonly $total = Box.make(this.realm, 3);
    }
    expect(encode(new Cart(realm), { realm })).toStrictEqual({
      realm: { _tag: "EncodedRealm" },
      $total: 3,
    });
  });

  test("keeps plain data as it is", () => {
    const value = { name: "desk", seats: 4, open: true, none: null, tags: ["a", "b"] };
    expect(encode(value)).toStrictEqual(value);
    expect(encode("text")).toBe("text");
    expect(encode(-0)).toBe(0);
  });

  test("drops undefined in an object and writes null for it in an array, as JSON does", () => {
    expect(encode({ kept: 1, gone: undefined })).toStrictEqual({ kept: 1 });
    expect(encode([1, undefined, 3])).toStrictEqual([1, null, 3]);
    const holes: Array<number> = [];
    holes[0] = 1;
    holes[2] = 3;
    expect(encode(holes)).toStrictEqual([1, null, 3]);
    expect(encode(undefined)).toBeNull();
  });

  test("writes a bigint, a symbol, a function and a number JSON cannot hold as markers", () => {
    function placeOrder(): void {}
    expect(
      encode({
        big: 123n,
        symbol: Symbol("seat"),
        call: placeOrder,
        nan: Number.NaN,
        up: Number.POSITIVE_INFINITY,
        down: Number.NEGATIVE_INFINITY,
      })
    ).toStrictEqual({
      big: { _tag: "EncodedBigInt", value: "123" },
      symbol: { _tag: "EncodedSymbol", value: "Symbol(seat)" },
      call: { _tag: "EncodedFunction", name: "placeOrder" },
      nan: { _tag: "EncodedNumber", value: "NaN" },
      up: { _tag: "EncodedNumber", value: "Infinity" },
      down: { _tag: "EncodedNumber", value: "-Infinity" },
    });
  });

  test("writes a Date, a Map, a Set and an Error as markers that hold what they carry", () => {
    const failure = new TypeError("seat taken");
    expect(
      encode({
        at: new Date(Date.UTC(2026, 0, 2)),
        invalid: new Date(Number.NaN),
        seats: new Map<unknown, unknown>([
          ["a", 1],
          [{ row: 2 }, new Set([3n])],
        ]),
        failure,
      })
    ).toStrictEqual({
      at: { _tag: "EncodedDate", value: "2026-01-02T00:00:00.000Z" },
      invalid: { _tag: "EncodedDate", value: "Invalid Date" },
      seats: {
        _tag: "EncodedMap",
        entries: [
          ["a", 1],
          [{ row: 2 }, { _tag: "EncodedSet", values: [{ _tag: "EncodedBigInt", value: "3" }] }],
        ],
      },
      failure: { _tag: "EncodedError", name: "TypeError", message: "seat taken" },
    });
  });

  test("writes a Sensitive value redacted and never reads what it seals, wiped or not", () => {
    let reads = 0;
    const sealed = Frond.Sensitive.seal({
      get token() {
        reads += 1;
        return "secret";
      },
    });
    expect(encode({ token: sealed })).toStrictEqual({ token: "<redacted>" });
    Frond.Sensitive.wipe(sealed);
    expect(encode({ token: sealed })).toStrictEqual({ token: "<redacted>" });
    expect(encode(sealed)).toBe("<redacted>");
    expect(reads).toBe(0);
    expect(JSON.stringify(encode({ token: sealed }))).not.toContain("secret");
  });

  test("reads a box, a computed value and a collection to their values with the realm", () => {
    const realm = Realm.make();
    const price = Box.make(realm, { amount: 4 });
    const doubled = Computed.make(realm, (read) => read(price).amount * 2);
    const rows = Collection.make(realm, { keyOf: (row: { readonly id: string }) => row.id });
    Realm.update(realm, (_read, write) => write.upsert(rows, { id: "a" }));
    const nested = Box.make(realm, { inner: price });
    expect(encode({ price, doubled, rows, nested }, { realm })).toStrictEqual({
      price: { amount: 4 },
      doubled: 8,
      rows: [{ id: "a" }],
      nested: { inner: { amount: 4 } },
    });
  });

  test("writes a box as a marker without the realm, and one it cannot read as unreadable", () => {
    const realm = Realm.make();
    const price = Box.make(realm, 4);
    const failing = Computed.make(realm, (): number => {
      throw new Error("no price");
    });
    expect(encode({ price }, {})).toStrictEqual({ price: { _tag: "EncodedBox" } });
    // A box of another realm cannot be read with this one.
    expect(encode({ price, failing }, { realm: Realm.make() })).toStrictEqual({
      price: { _tag: "EncodedUnreadable" },
      failing: { _tag: "EncodedUnreadable" },
    });
  });

  test("writes a cycle as a marker, and a value met twice off a cycle in full", () => {
    const shared = { id: "s" };
    const looped: { self?: unknown; list: Array<unknown>; shared: unknown; again: unknown } = {
      list: [],
      shared,
      again: shared,
    };
    looped.self = looped;
    looped.list.push(looped.list);
    expect(encode(looped)).toStrictEqual({
      list: [{ _tag: "EncodedCycle" }],
      shared: { id: "s" },
      again: { id: "s" },
      self: { _tag: "EncodedCycle" },
    });
  });

  test("writes what lies past the depth limit as a marker", () => {
    const deep = { a: { b: { c: { d: 1 } } } };
    expect(encode(deep, { depthLimit: 2 })).toStrictEqual({
      a: { b: { c: { _tag: "EncodedDepthLimit" } } },
    });
    // The default limit is 32: of 40 nested objects, those at depths 0 to 32 are walked.
    let nested: unknown = 0;
    for (let level = 0; level < 40; level += 1) {
      nested = { next: nested };
    }
    let walked: unknown = encode(nested);
    let depth = 0;
    while (typeof walked === "object" && walked !== null && "next" in walked) {
      walked = walked.next;
      depth += 1;
    }
    expect(depth).toBe(33);
    expect(walked).toStrictEqual({ _tag: "EncodedDepthLimit" });
  });

  test("writes a throwing getter or a revoked proxy as unreadable, and the rest as it is", () => {
    const { proxy, revoke } = Proxy.revocable({ id: 1 }, {});
    revoke();
    const trapped = new Proxy(
      { id: 2 },
      {
        ownKeys: () => {
          throw new Error("no keys");
        },
      }
    );
    const value = {
      kept: 1,
      get broken(): number {
        throw new Error("getter failed");
      },
      proxy,
      trapped,
      list: [proxy, 2],
    };
    expect(encode(value)).toStrictEqual({
      kept: 1,
      broken: { _tag: "EncodedUnreadable" },
      proxy: { _tag: "EncodedUnreadable" },
      trapped: { _tag: "EncodedUnreadable" },
      list: [{ _tag: "EncodedUnreadable" }, 2],
    });
    expect(encode(proxy)).toStrictEqual({ _tag: "EncodedUnreadable" });
  });

  test("answers data that survives JSON.stringify unchanged", () => {
    const realm = Realm.make();
    const looped: Record<string, unknown> = {};
    looped["self"] = looped;
    const value = {
      big: 1n,
      at: new Date(0),
      seats: new Map([[1, new Set([Number.NaN])]]),
      token: Frond.Sensitive.seal("secret"),
      price: Box.make(realm, { amount: undefined, list: [undefined] }),
      looped,
      failure: new Error("lost"),
    };
    const encoded = encode(value, { realm });
    expect(throughJson(encoded)).toStrictEqual(encoded);
  });
});
