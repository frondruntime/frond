// Printed by docs/public/nodes/nodes.md.

import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Profile } from "./nodes";

// #region evict
test("an evict ends the incarnation and the next read starts a new one", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const original = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async (input: string | URL | Request) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("offline");
        }
        return Response.json({ id: String(input).split("/").pop(), name: `Ada ${calls}` });
      }) as unknown as typeof fetch;

      try {
        const profile = runtime.handle(Profile, { userId: "ada" });
        const tagOf = () => Realm.untracked(runtime.realm, (read) => read(profile.state))._tag;

        expect(tagOf()).toBe("Idle");
        const first = yield* profile.read;
        expect(tagOf()).toBe("Ready");
        expect(calls).toBe(2);

        yield* profile.evict;
        expect(tagOf()).toBe("Idle");

        const second = yield* profile.read;
        expect(second).not.toBe(first);
        expect(second.result.id).toBe("ada");
        expect(calls).toBe(3);
        expect(runtime.handle(Profile, { userId: "ada" })).toBe(profile);
      } finally {
        globalThis.fetch = original;
        yield* runtime.stop;
      }
    })
  ));
// #endregion
