/// <reference types="bun" />
// The tests the /effect page stands on. The clock region is printed on the page; the context test
// runs the page's context sample as it is printed. The site's fixture run
// (`bun --conditions=source test apps/site/src/landing`) runs both beside `demoRuns.test.ts`.
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { memoryNames, Names } from "./clients";
import { Catalog, startInRegion } from "./effect";
import { Session } from "./sections";

test("a node reads the context the runtime started in", async () => {
  const runtime = await Effect.runPromise(startInRegion);
  const catalog = await Effect.runPromise(runtime.handle(Catalog).read);
  await Effect.runPromise(runtime.stop);
  expect(catalog.result.region).toBe("us");
});

// #region clock
test("the session is read once the clock moves", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const reading = yield* Effect.forkChild(runtime.handle(Session).read);
      // The session's client answers after 100 millis of Effect's clock, not of the wall's.
      yield* TestClock.adjust("1 second");
      const session = yield* Fiber.join(reading);
      expect(session.result.userId).toBe("ann");
      yield* runtime.stop;
    }).pipe(Effect.provideService(Names, memoryNames("ann")), Effect.provide(TestClock.layer()))
  ));
// #endregion
