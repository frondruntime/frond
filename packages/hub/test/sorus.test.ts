// The hub's read of an attached app's declared Sorus state, through a follower of the hub.
import { afterEach, describe, expect, test } from "bun:test";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools } from "@frondruntime/devtools";
import { Box, Realm } from "@frondruntime/sorus";
import {
  eventually,
  failureOf,
  followerOf,
  run,
  startHub,
  successOf,
  type TestClient,
} from "./hubTestFixtures";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const untilAttached = (client: TestClient) =>
  eventually(
    async () => successOf(await client.call("list_runtimes"))["runtimes"],
    (runtimes) => Array.isArray(runtimes) && runtimes.length === 1
  );

/** A runtime attached to a fresh hub, declaring the shape `shapeOf` makes in its realm. */
const attachedWith = async (shapeOf?: (realm: Realm) => object) => {
  const hub = await startHub();
  cleanups.push(hub.stop);
  const client = await followerOf(hub.readUrl);
  const runtime: TestRuntime = await run(Testing.start());
  cleanups.push(() => run(runtime.stop));
  const shape = shapeOf?.(runtime.realm);
  const attachment = attachDevtools(runtime, {
    url: hub.attachUrl,
    name: "shop",
    realm: runtime.realm,
    reconnectDelay: "10 millis",
    ...(shape === undefined ? {} : { sorus: { shape } }),
  });
  cleanups.push(attachment.close);
  await untilAttached(client);
  return { client, runtime };
};

describe("read_sorus_snapshot", () => {
  test("answers the declared shape's values as they are when it is read", async () => {
    let theme: Box<string> | undefined;
    const { client, runtime } = await attachedWith((realm) => {
      theme = Box.make(realm, "dark");
      return { theme, cart: { items: Box.make(realm, [{ sku: "a", count: 1 }]) } };
    });
    expect(successOf(await client.call("read_sorus_snapshot", { runtime: "shop" }))).toStrictEqual({
      snapshot: { theme: "dark", cart: { items: [{ sku: "a", count: 1 }] } },
    });

    const box = theme;
    if (box === undefined) {
      throw new Error("the shape was not made");
    }
    Realm.update(runtime.realm, (_read, write) => {
      write(box, "light");
    });
    expect(successOf(await client.call("read_sorus_snapshot", { runtime: "shop" }))).toMatchObject({
      snapshot: { theme: "light" },
    });
  });

  test("answers what Sorus threw, encoded, for a shape it cannot read", async () => {
    const { client } = await attachedWith(() => ({ note: "plain" }));
    expect(successOf(await client.call("read_sorus_snapshot", { runtime: "shop" }))).toMatchObject({
      snapshot: { _tag: "EncodedUnreadable", error: { name: "SorusUsageError" } },
    });
  });

  test("answers a declared box that holds null as null", async () => {
    const { client } = await attachedWith((realm) => Box.make<string | null>(realm, null));
    expect(successOf(await client.call("read_sorus_snapshot", { runtime: "shop" }))).toStrictEqual({
      snapshot: null,
    });
  });

  test("answers SorusNotDeclared when the app declared no shape", async () => {
    const { client } = await attachedWith();
    expect(failureOf(await client.call("read_sorus_snapshot", { runtime: "shop" }))).toBe(
      "SorusNotDeclared"
    );
  });
});
