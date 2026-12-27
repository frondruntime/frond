// What an agent reads of an app's Sorus state through a follower of the hub: a node's sources in
// depth, and the write log of an app that turned it on.
import { afterEach, describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import {
  type AttachOptions,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
} from "@frondruntime/devtools";
import { Atom, Box, Collection, Computed, Model, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import {
  eventually,
  followerOf,
  run,
  startHub,
  successOf,
  type TestClient,
} from "./hubTestFixtures";

interface Row {
  readonly id: string;
  readonly $done: Box<boolean>;
}

class Desk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.structure<{ readonly room: string }>(),
    result: Frond.Result.type<{
      $seats: Box<number>;
      $double: Computed<number>;
      $token: Box<Frond.Sensitive<string>>;
      rows: Collection<string, Row>;
    }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { realm } = context;
        const $seats = Box.make(realm, 4, { name: "seats" });
        return yield* Effect.succeed({
          $seats,
          $double: Computed.make(realm, (read) => read($seats) * 2, { name: "double" }),
          $token: Box.make(realm, Frond.Sensitive.seal("first-secret")),
          rows: Collection.make<string, Row>(realm, { keyOf: (row) => row.id }),
        });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      book: Frond.Operation(
        function* (context, count: number) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) => write(context.result.$seats, count))
          );
        },
        { admission: "queue", timeout: "unbounded" }
      ),
    },
  }
) {}

// Passes its desk's box on in its own result.
class Lobby extends Frond.Node(
  {
    name: "Lobby",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $seats: Box<number>; $open: Box<boolean> }>(),
    dependencies: Frond.Dependencies(() => ({ desk: Frond.Dependency.on(Desk, { room: "a" }) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $seats: context.dependencies.desk.result.$seats,
          $open: Box.make(context.realm, false),
        });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// What may hold the shelf's rows beside it; made first, so it is looked into first.
class Picker extends Frond.Node(
  {
    name: "Picker",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $picked: Box<Row | undefined> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* ({ realm }) {
        return yield* Effect.succeed({ $picked: Box.make<Row | undefined>(realm, undefined) });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Shelf extends Frond.Node(
  {
    name: "Shelf",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{
      $list: Box<ReadonlyArray<Row>>;
      $size: Computed<number>;
      cache: Map<string, Box<number>>;
      pulse: Atom;
      rows: Collection<string, Row>;
      runs: { count: number };
    }>(),
  },
  {
    acquire: Frond.Acquire(
      function* ({ realm }) {
        const runs = { count: 0 };
        const rowOf = (id: string): Row => ({ id, $done: Box.make(realm, false) });
        const $list = Box.make<ReadonlyArray<Row>>(realm, [rowOf("a"), rowOf("b")]);
        return yield* Effect.succeed({
          $list,
          $size: Computed.make(realm, (read) => {
            runs.count += 1;
            return read($list).length;
          }),
          cache: new Map<string, Box<number>>(),
          pulse: Atom.make(realm),
          rows: Collection.make<string, Row>(realm, { keyOf: (row) => row.id }),
          runs,
        });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// Holds in its result the box the test parks here before it reads the node.
const parking: { $box?: Box<number> } = {};

class Locker extends Frond.Node(
  {
    name: "Locker",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $held: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* ({ realm }) {
        return yield* Effect.succeed({ $held: parking.$box ?? Box.make(realm, 0) });
      },
      { timeout: "unbounded" }
    ),
  }
) {}

interface WrittenSource {
  readonly places: ReadonlyArray<{ readonly node: string; readonly path: string }>;
}

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const attachedWith = async (sorusOf?: (realm: Realm) => NonNullable<AttachOptions["sorus"]>) => {
  const hub = await startHub();
  cleanups.push(hub.stop);
  const client = await followerOf(hub.readUrl);
  const runtime: TestRuntime = await run(Testing.start());
  cleanups.push(() => run(runtime.stop));
  const sorus = sorusOf?.(runtime.realm) ?? {};
  const attachment = attachDevtools(runtime, {
    url: hub.attachUrl,
    name: "shop",
    realm: runtime.realm,
    reconnectDelay: "10 millis",
    sorus,
  });
  cleanups.push(attachment.close);
  const runtimes = await eventually(
    async () =>
      successOf(await client.call("list_runtimes"))["runtimes"] as ReadonlyArray<{
        readonly writes: boolean;
      }>,
    (listed) => listed.length === 1
  );
  return { client, runtime, realm: runtime.realm, writesOn: runtimes[0]?.writes };
};

const writesOf = async (client: TestClient, filters: Record<string, unknown> = {}) => {
  const query = { runtime: "shop", kind: "write", ...filters };
  const { records } = successOf(await client.call("search_log", query));
  return (records as ReadonlyArray<{ readonly write: Record<string, unknown> }>).map(
    ({ write }) => write
  );
};

const untilWrites = (client: TestClient, count: number) =>
  eventually(
    () => writesOf(client),
    (writes) => writes.length >= count
  );

// The runtime numbers incarnations across its instances, so only the first one made is 1.
const deskA = { node: "Desk", keyText: '{"room":"a"}', incarnation: 1 };

describe("read_node", () => {
  test("answers each Sorus source in the value with what Sorus knows of it, when asked", async () => {
    const { client, runtime, realm } = await attachedWith();
    const desk = await run(runtime.handle(Desk, { room: "a" }).read);
    const stop = Realm.watch(
      realm,
      (read) => read(desk.result.$double),
      () => undefined
    );
    const address = { runtime: "shop", node: "Desk", keyText: '{"room":"a"}' };
    const { value } = successOf(await client.call("read_node", { ...address, sorus: "deep" }));
    expect(value).toStrictEqual({
      $seats: {
        _tag: "EncodedSource",
        kind: "box",
        path: "$seats",
        name: "seats",
        value: 4,
        observers: 1,
        dependencies: [],
        dependencyPaths: [],
        stages: [],
      },
      $double: expect.objectContaining({
        kind: "computed",
        path: "$double",
        value: 8,
        observers: 1,
        dependencies: ["seats"],
        dependencyPaths: ["$seats"],
      }),
      $token: expect.objectContaining({ kind: "box", path: "$token", value: "<redacted>" }),
      rows: expect.objectContaining({ kind: "collection", path: "rows", value: [] }),
    });
    stop();
    expect(successOf(await client.call("read_node", address))["value"]).toStrictEqual({
      $seats: 4,
      $double: 8,
      $token: "<redacted>",
      rows: [],
    });
  });
});

describe("the write log", () => {
  test("is off unless the app turns it on", async () => {
    const { client, runtime, writesOn } = await attachedWith();
    expect(writesOn).toBe(false);
    const desk = runtime.handle(Desk, { room: "a" });
    await run(desk.read);
    await run(desk.operations.book(5));
    await eventually(
      async () => successOf(await client.call("search_log", { runtime: "shop" }))["records"],
      (records) => (records as ReadonlyArray<unknown>).length === 4
    );
    expect(await writesOf(client)).toStrictEqual([]);
  });

  test("shows an operation's write and a direct one, by the instance and path", async () => {
    const { client, runtime, realm, writesOn } = await attachedWith(() => ({ writes: true }));
    expect(writesOn).toBe(true);
    const desk = runtime.handle(Desk, { room: "a" });
    const { $seats } = (await run(desk.read)).result;
    await run(desk.operations.book(5));
    Realm.update(realm, (_read, write) => write($seats, 6), { name: "tidy" });
    const seats = { places: [{ ...deskA, path: "$seats" }], name: "seats" };
    expect(await untilWrites(client, 2)).toStrictEqual([
      {
        at: expect.any(Number),
        stages: ["book"],
        boxes: [{ ...seats, before: 4, after: 5 }],
        collections: [],
        atoms: [],
      },
      {
        at: expect.any(Number),
        name: "tidy",
        stages: [],
        boxes: [{ ...seats, before: 5, after: 6 }],
        collections: [],
        atoms: [],
      },
    ]);
    expect(await writesOf(client, { node: "Desk", incarnation: 1 })).toHaveLength(2);
    expect(await writesOf(client, { node: "Lobby" })).toStrictEqual([]);
  });

  test("names every instance whose value holds a box, and finds the write by each", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const lobby = { node: "Lobby", keyText: "", incarnation: 1 };
    const { $seats, $open } = (await run(runtime.handle(Lobby).read)).result;
    Realm.update(realm, (_read, write) => {
      write($seats, 9);
      write($open, true);
    });
    expect((await untilWrites(client, 1))[0]?.["boxes"]).toStrictEqual([
      {
        places: [
          { ...lobby, path: "$seats" },
          { ...deskA, incarnation: 2, path: "$seats" },
        ],
        name: "seats",
        before: 4,
        after: 9,
      },
      { places: [{ ...lobby, path: "$open" }], before: false, after: true },
    ]);
    expect(await writesOf(client, { node: "Desk" })).toHaveLength(1);
    expect(await writesOf(client, { node: "Lobby" })).toHaveLength(1);
  });

  test("shows a collection's rows, and finds the boxes of a row written later", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const { rows } = (await run(runtime.handle(Desk, { room: "a" }).read)).result;
    const $done = Box.make(realm, false);
    Realm.update(realm, (_read, write) => write.upsert(rows, { id: "x", $done }));
    Realm.update(realm, (_read, write) => write($done, true));
    const [added, done] = await untilWrites(client, 2);
    expect(added?.["collections"]).toStrictEqual([
      {
        places: [{ ...deskA, path: "rows" }],
        rows: [{ key: "x", after: { id: "x", $done: false } }],
        reordered: true,
      },
    ]);
    expect(await writesOf(client, { node: "Desk", text: "$done" })).toHaveLength(2);
    expect(done?.["boxes"]).toStrictEqual([
      { places: [{ ...deskA, path: "rows[x].$done" }], before: false, after: true },
    ]);
  });

  test("shows the declared shape and named boxes, and none of the runtime's own", async () => {
    let $theme: Box<string> | undefined;
    const { client, runtime, realm } = await attachedWith((made) => {
      $theme = Box.make(made, "dark");
      return { writes: true, shape: { look: { $theme } } };
    });
    const theme = $theme;
    if (theme === undefined) {
      throw new Error("the shape was not made");
    }
    const $width = Box.make(realm, 1, { name: "width" });
    const $loose = Box.make(realm, 1);
    // A watched handle has the runtime keep boxes of its own, which every job writes.
    const desk = runtime.handle(Desk, { room: "a" });
    const stop = Realm.watch(
      realm,
      (read) => [read(desk.state), read(desk.busy), read(desk.landedAt)],
      () => undefined
    );
    await run(desk.read);
    await run(desk.evict);
    await run(desk.read);
    Realm.update(realm, (_read, write) => write($loose, 2));
    Realm.update(realm, (_read, write) => {
      write(theme, "light");
      write($width, 2);
    });
    const { $seats } = (await run(desk.read)).result;
    Realm.update(realm, (_read, write) => write($seats, 7));
    stop();
    expect((await untilWrites(client, 2)).map(({ boxes }) => boxes)).toStrictEqual([
      [
        { places: [{ path: "look.$theme" }], before: "dark", after: "light" },
        { places: [], name: "width", before: 1, after: 2 },
      ],
      [
        {
          places: [{ ...deskA, incarnation: 3, path: "$seats" }],
          name: "seats",
          before: 4,
          after: 7,
        },
      ],
    ]);
  });

  test("keeps a sealed value sealed and leaves a very long one out", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const { $token } = (await run(runtime.handle(Desk, { room: "a" }).read)).result;
    const $text = Box.make(realm, "short", { name: "text" });
    Realm.update(realm, (_read, write) => {
      write($token, Frond.Sensitive.seal("second-secret"));
      write($text, "x".repeat(20_000));
    });
    const [write] = await untilWrites(client, 1);
    expect(write?.["boxes"]).toStrictEqual([
      { places: [{ ...deskA, path: "$token" }], before: "<redacted>", after: "<redacted>" },
      {
        places: [],
        name: "text",
        before: "short",
        after: { _tag: "EncodedTooLong", characters: 20_002 },
      },
    ]);
    expect(JSON.stringify(write)).not.toContain("secret");
  });

  test("places a box where it stands as each update lands, however it got there", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const { $picked } = (await run(runtime.handle(Picker).read)).result;
    const { $list, cache, rows } = (await run(runtime.handle(Shelf).read)).result;
    const [first, last] = Realm.untracked(realm, (read) => read($list));
    if (first === undefined || last === undefined) {
      throw new Error("the shelf was made empty");
    }
    const placesAfter = async (recipe: Parameters<typeof Realm.update>[1]) => {
      const before = (await writesOf(client)).length;
      Realm.update(realm, recipe);
      const write = (await untilWrites(client, before + 1)).at(-1);
      return (write?.["boxes"] as ReadonlyArray<WrittenSource>).map(({ places }) =>
        places.map(({ node, path }) => `${node} ${path}`)
      );
    };
    expect(await placesAfter((_read, write) => write($picked, last))).toStrictEqual([
      ["Picker $picked"],
    ]);
    expect(await placesAfter((_read, write) => write(last.$done, true))).toStrictEqual([
      ["Picker $picked.$done", "Shelf $list[1].$done"],
    ]);
    // Neither the row's old index nor the box it was picked in is kept.
    await placesAfter((_read, write) => {
      write($picked, undefined);
      write($list, [last]);
    });
    expect(await placesAfter((_read, write) => write(last.$done, false))).toStrictEqual([
      ["Shelf $list[0].$done"],
    ]);
    const $count = Box.make(realm, 0);
    cache.set("k", $count);
    expect(await placesAfter((_read, write) => write($count, 1))).toStrictEqual([
      ["Shelf cache[0]"],
    ]);
    // A box written while it stood nowhere, then put in the shelf's list.
    const early = { id: "e", $done: Box.make(realm, false) };
    Realm.update(realm, (_read, write) => write(early.$done, true));
    await placesAfter((_read, write) => write($list, [early]));
    expect(await placesAfter((_read, write) => write(early.$done, false))).toStrictEqual([
      ["Shelf $list[0].$done"],
    ]);
    // A row and its box written in the update that adds it.
    const added = { id: "x", $done: Box.make(realm, false) };
    expect(
      await placesAfter((_read, write) => {
        write.upsert(rows, added);
        write(added.$done, true);
      })
    ).toStrictEqual([["Shelf rows[x].$done"]]);
  });

  test("places a box written while it stood nowhere once a node's value lands with it", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const $box = Box.make(realm, 0);
    parking.$box = $box;
    const before = (await writesOf(client)).length;
    Realm.update(realm, (_read, write) => write($box, 1));
    await run(runtime.handle(Locker).read);
    Realm.update(realm, (_read, write) => write($box, 2));
    const write = (await untilWrites(client, before + 1)).at(-1);
    expect(
      (write?.["boxes"] as ReadonlyArray<WrittenSource>).map(({ places }) =>
        places.map(({ node, path }) => `${node} ${path}`)
      )
    ).toStrictEqual([["Locker $held"]]);
  });

  test("does not look into the realm a model holds", async () => {
    class Cart extends Model.Class {
      readonly $total = Box.make(this.realm, 0);
    }
    let cart: Cart | undefined;
    const { client, realm } = await attachedWith((made) => {
      cart = new Cart(made);
      return { writes: true, shape: { cart } };
    });
    const $loose = Box.make(realm, 0);
    Realm.update(realm, (_read, write) => {
      write($loose, 1);
      write((cart as Cart).$total, 1);
    });
    expect((await untilWrites(client, 1))[0]?.["boxes"]).toStrictEqual([
      { places: [{ path: "cart.$total" }], before: 0, after: 1 },
    ]);
  });

  test("finds a named box that stands nowhere, unless a node is asked for", async () => {
    const { client, realm } = await attachedWith(() => ({ writes: true }));
    const $width = Box.make(realm, 1, { name: "width" });
    Realm.update(realm, (_read, write) => write($width, 2));
    expect((await untilWrites(client, 1))[0]?.["boxes"]).toStrictEqual([
      { places: [], name: "width", before: 1, after: 2 },
    ]);
    expect(await writesOf(client, { node: "Desk" })).toStrictEqual([]);
  });

  test("finds a box put in a plain array later, once a write has the app looked through", async () => {
    const fields: Array<Box<number>> = [];
    const { client, realm } = await attachedWith(() => ({ writes: true, shape: { fields } }));
    const $input = Box.make(realm, 0);
    Realm.update(realm, (_read, write) => write($input, 1));
    fields.push($input);
    const $other = Box.make(realm, 0, { name: "other" });
    Realm.update(realm, (_read, write) => {
      write($input, 2);
      write($other, 1);
    });
    expect((await untilWrites(client, 1))[0]?.["boxes"]).toContainEqual({
      places: [{ path: "fields[0]" }],
      before: 1,
      after: 2,
    });
  });

  test("shows an update of an atom alone, and runs no computed value to place it", async () => {
    const { client, runtime, realm } = await attachedWith(() => ({ writes: true }));
    const { pulse, runs } = (await run(runtime.handle(Shelf).read)).result;
    Realm.update(realm, (_read, write) => write.changed(pulse));
    const [write] = await untilWrites(client, 1);
    expect(write?.["atoms"]).toStrictEqual([
      { places: [{ node: "Shelf", keyText: "", incarnation: 1, path: "pulse" }] },
    ]);
    expect(runs.count).toBe(0);
  });
});
