// Printed by docs/public/nodes/dependencies.md.

import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Source } from "@frondruntime/sorus";
import { Effect } from "effect";
import { OpenSocket } from "./cleanup";
import { Cart, Channel, Directory, Formats, Session, Thread } from "./dependencies";
import { memoryNames, Names } from "./session";

// #region cascade
test("evicting the session takes the transport and the directory with it", () => {
  const lifetime: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const directory = runtime.handle(Directory);
        const original = yield* directory.read;
        expect(Source.peek(original.result.$rooms)).toEqual(["lobby", "garden"]);
        expect(lifetime).toEqual(["opened"]);

        yield* runtime.handle(Session).evict;

        const reloaded = yield* directory.read;
        expect(reloaded).not.toBe(original);
        expect(lifetime).toEqual(["opened", "closed", "opened"]);
      } finally {
        yield* runtime.stop;
      }
    }).pipe(
      Effect.provideService(OpenSocket, () => {
        lifetime.push("opened");
        return {
          rooms: () => ["lobby", "garden"],
          close: () => void lifetime.push("closed"),
        };
      }),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
});
// #endregion

// #region sharedChannel
test("a thread replies through its channel and shows the reply from the channel's box", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const channel = runtime.handle(Channel, { channelId: "general" });
        yield* channel.operations.post({ text: "lunch?", replyTo: null });
        const thread = runtime.handle(Thread, { channelId: "general", postId: 1 });
        const { result } = yield* thread.read;

        yield* thread.operations.reply("yes");
        expect(Source.peek(result.$replies).map((post) => post.text)).toEqual(["yes"]);

        // Every thread of the channel reads the same channel instance.
        yield* runtime.handle(Thread, { channelId: "general", postId: 2 }).read;
        expect(runtime.inspect().filter((entry) => entry.node === "Channel")).toHaveLength(1);
      } finally {
        yield* runtime.stop;
      }
    })
  ));
// #endregion

test("evicting the formats takes the cart and its model with it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const cart = runtime.handle(Cart);
        const original = yield* cart.read;
        yield* runtime.handle(Formats).evict;
        const rebuilt = yield* cart.read;

        expect(rebuilt.result.total).not.toBe(original.result.total);
        expect(Source.peek(rebuilt.result.total.$label)).toBe("12.50");
      } finally {
        yield* runtime.stop;
      }
    })
  ));
