// Printed by docs/public/failures/lifetime.md.

import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { OpenSocket, Transport } from "./cleanup";
import { memoryNames, Names } from "./session";

// #region stop
test("stop waits for the socket the acquire opened to close", () => {
  const lifetime: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const testRuntime = yield* Testing.start();
      try {
        const runtime = yield* Frond.Runtime.start({
          realm: testRuntime.realm,
          closeTimeout: "5 seconds",
        });

        yield* runtime.handle(Transport).read;
        expect(lifetime).toEqual(["opened with token-ada"]);
        yield* runtime.stop;
        expect(lifetime).toEqual(["opened with token-ada", "closed"]);
      } finally {
        yield* testRuntime.stop;
      }
    }).pipe(
      Effect.provideService(OpenSocket, (token) => {
        lifetime.push(`opened with ${token}`);
        return { rooms: () => [], close: () => void lifetime.push("closed") };
      }),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
});
// #endregion
