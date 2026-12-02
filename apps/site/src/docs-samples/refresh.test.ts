// Printed by docs/public/nodes/refresh.md.

import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm, Source } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Directory } from "./refresh";

// #region landedParams
test("a refresh writes the rooms and lands its params, and a failed one changes neither", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const directory = runtime.handle(Directory);
        const paramsOf = () => Realm.untracked(runtime.realm, (read) => read(directory.params));
        const original = yield* directory.read;
        expect(Source.peek(original.result.$rooms)).toEqual(["lobby", "garden", "library"]);

        yield* directory.refresh({ filter: "li" });
        expect(Source.peek(original.result.$rooms)).toEqual(["library"]);
        expect(paramsOf()).toEqual({ filter: "li" });
        expect(yield* directory.read).toBe(original);

        expect(yield* Effect.flip(directory.refresh({ filter: "" }))).toEqual({
          _tag: "Failed",
          failure: "filter must not be empty",
        });
        expect(Source.peek(original.result.$rooms)).toEqual(["library"]);
        expect(paramsOf()).toEqual({ filter: "li" });
      } finally {
        yield* runtime.stop;
      }
    })
  ));
// #endregion
