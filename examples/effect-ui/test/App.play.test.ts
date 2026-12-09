// Plays the app on Effect UI's test host with every Layer real: the Frond runtime, its node, and
// the queries and commands over it.
import { expect, test } from "bun:test";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Source } from "@frondruntime/sorus-effect";
import { Effect, Layer } from "effect";
import { App } from "../src/App.ts";
import { FrondRuntime } from "../src/FrondRuntime.ts";

const count = HtmlLocator.role("status", { name: "Count" });
const increment = HtmlLocator.role("button", { name: "Increment" });
const evict = HtmlLocator.role("button", { name: "Evict" });
const journal = HtmlLocator.role("list", { name: "Journal" });

// The acquire sleeps 20 ms on the real clock, and a step settles only the work already queued.
const loaded = Effect.sleep("60 millis");

test("an operation and an evict, rendered through Effect UI, and a stop at unmount", async () => {
  const $journal = await Effect.gen(function* () {
    const { $journal } = yield* FrondRuntime;
    const play = yield* HtmlPlay.make(App, {});
    yield* play.expect(Locator.text("Loading…")).toExist();
    yield* loaded;
    yield* play.expect(count).toHaveText("0");

    // The operation's box write reaches the page through the query's stream.
    yield* play.click(increment);
    yield* play.click(increment);
    yield* play.expect(count).toHaveText("2");

    // The evict closes the incarnation's scope, and the query's next read acquires a new one.
    yield* play.click(evict);
    yield* loaded;
    yield* play.expect(count).toHaveText("0");
    yield* play.expect(journal).toHaveText("acquired aclosed aacquired a");
    return $journal;
  }).pipe(
    Effect.provide(FrondRuntime.layer.pipe(Layer.provideMerge(TestHost.layer()))),
    Effect.scoped,
    Effect.runPromise
  );

  // Closing the Layer stopped the runtime, which closed the second incarnation. The realm was
  // disposed after, and a disposed realm keeps its last values.
  expect(Source.peek($journal)).toEqual(["acquired a", "closed a", "acquired a", "closed a"]);
});

test("an evict while the acquire runs shows the next incarnation, not a failure", async () => {
  await Effect.gen(function* () {
    const play = yield* HtmlPlay.make(App, {});
    yield* play.expect(Locator.text("Loading…")).toExist();
    yield* play.click(evict);
    yield* loaded;
    yield* play.expect(count).toHaveText("0");
  }).pipe(
    Effect.provide(FrondRuntime.layer.pipe(Layer.provideMerge(TestHost.layer()))),
    Effect.scoped,
    Effect.runPromise
  );
});
