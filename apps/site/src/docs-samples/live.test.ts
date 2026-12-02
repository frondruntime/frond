/// <reference types="bun" />
// Covers the claims of docs/public/work/live.md.
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { FetchPrice, sent, Ticker, Unread } from "./live";

const turns = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow);

test("the live body fetches a price each second, and a failed poll keeps the last one", () => {
  let price = 100;
  return Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const { result } = yield* runtime.handle(Ticker, { symbol: "ACME" }).read;
      const read = () => Realm.untracked(runtime.realm, (get) => get(result.$price));
      yield* runtime.awaitEvent((event) => event._tag === "LiveStarted");
      yield* turns;
      expect(read()).toBe(100);

      price = 101;
      yield* TestClock.adjust("1 second");
      yield* turns;
      expect(read()).toBe(101);

      // A failed poll keeps the last price, and the next one lands.
      price = -1;
      yield* TestClock.adjust("1 second");
      yield* turns;
      expect(read()).toBe(101);
      price = 102;
      yield* TestClock.adjust("1 second");
      yield* turns;
      expect(read()).toBe(102);
      yield* runtime.stop;
    }).pipe(
      Effect.provideService(FetchPrice, () =>
        Effect.suspend(() =>
          price < 0 ? Effect.fail("Unavailable" as const) : Effect.succeed(price)
        )
      ),
      Effect.provide(TestClock.layer())
    )
  );
});

test("a publish reaches the live body that subscribed before it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const { result } = yield* runtime.handle(Unread).read;
      yield* runtime.awaitEvent((event) => event._tag === "LiveStarted");
      yield* turns;

      runtime.publish(sent, "hello");
      yield* turns;
      expect(Realm.untracked(runtime.realm, (get) => get(result.$count))).toBe(1);
      yield* runtime.stop;
    })
  ));
