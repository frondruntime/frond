/// <reference types="bun" />
// Backs the samples in docs/public/work/recipes.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { type Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  Archive,
  Delivery,
  Feed,
  History,
  loadMore,
  Outbox,
  type Page,
  showPage,
  Violation,
} from "./recipes";
import { Book, Seats, Wallet } from "./recipes.booking";

// A server whose rows are two to a page; `post` can write and then never answer.
const server = (answers = true) => {
  const rows = ["a", "b", "c", "d", "e"];
  return {
    rows,
    page: (cursor: number): Effect.Effect<Page> =>
      Effect.sync(() => ({
        rows: rows.slice(cursor * 2, cursor * 2 + 2),
        next: (cursor + 1) * 2 < rows.length ? cursor + 1 : undefined,
      })),
    post: (text: string) =>
      Effect.andThen(
        Effect.sync(() => void rows.unshift(text)),
        answers ? Effect.void : Effect.never
      ),
  };
};

const startWith = (history = server()) =>
  Effect.runPromise(Testing.start().pipe(Effect.provideService(History, history)));

const peek = <A>(runtime: TestRuntime, box: Box<A>): A =>
  Realm.untracked(runtime.realm, (read) => read(box));

test("load more appends, and on a stale list appends to the new first page", async () => {
  const history = server();
  await using runtime = await startWith(history);
  const feed = runtime.handle(Feed);
  const { result } = await Effect.runPromise(feed.read);

  await loadMore(runtime);
  expect(peek(runtime, result.$rows)).toEqual(["a", "b", "c", "d"]);

  history.rows.unshift("new");
  await Effect.runPromise(feed.validity.invalidate);
  await loadMore(runtime);
  expect(peek(runtime, result.$rows)).toEqual(["new", "a", "b", "c"]);
});

test("a page number is a param, and a refresh lands that page", async () => {
  await using runtime = await startWith();
  const { result } = await Effect.runPromise(runtime.handle(Archive).read);

  await showPage(runtime, 1);
  expect(peek(runtime, result.$rows)).toEqual(["c", "d"]);
});

test("an unanswered write is answered as unknown and marks the list stale", async () => {
  const history = server(false);
  await Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const outbox = runtime.handle(Outbox);
      const { result } = yield* outbox.read;
      const sending = Frond.runEffect(outbox.operations.send("hello"));
      yield* Effect.promise(() => Promise.resolve());
      yield* TestClock.adjust("5 seconds");

      expect(yield* Effect.promise(() => sending)).toMatchObject({ value: "unknown" });
      yield* outbox.read;
      yield* Testing.settle(runtime);
      expect(peek(runtime, result.$sent)).toEqual(["hello", "a"]);
      yield* runtime.stop;
    }).pipe(Effect.provideService(History, history), Effect.provide(TestClock.layer()))
  );
});

test("a status outside the protocol is recorded and answered as a value", async () => {
  const seen: Array<string> = [];
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(Violation, (message) => Effect.sync(() => void seen.push(message)))
    )
  );
  const delivery = runtime.handle(Delivery);

  expect(await Effect.runPromise(delivery.operations.parse("lost"))).toBe("unknown");
  expect(seen).toEqual(["delivery status outside the protocol"]);
  await Effect.runPromise(Testing.settle(runtime));
  expect(runtime.reported).toEqual([]);
});

test("a booking whose charge fails releases the seat it held", async () => {
  await using runtime = await startWith();
  const { result: seats } = await Effect.runPromise(runtime.handle(Seats).read);
  const { result: wallet } = await Effect.runPromise(runtime.handle(Wallet).read);

  expect(await Frond.runEffect(runtime.workflow(Book, 100))).toMatchObject({ _tag: "Failure" });
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, seats.$held)).toBe(false);

  expect(await Frond.runEffect(runtime.workflow(Book, 4))).toMatchObject({ _tag: "Success" });
  expect(peek(runtime, seats.$held)).toBe(true);
  expect(peek(runtime, wallet.$balance)).toBe(6);
});
