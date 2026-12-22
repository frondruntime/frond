/// <reference types="bun" />
// Backs the samples in docs/public/work/recipes.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { type Box, Realm } from "@frondruntime/sorus";
import { Deferred, Effect } from "effect";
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

test("load more on a stale list that nothing read repeats a row", async () => {
  const history = server();
  await using runtime = await startWith(history);
  const feed = runtime.handle(Feed);
  const { result } = await Effect.runPromise(feed.read);

  history.rows.unshift("new");
  await Effect.runPromise(feed.validity.invalidate);
  await Effect.runPromise(feed.operations.loadMore());
  expect(peek(runtime, result.$rows)).toEqual(["a", "b", "b", "c"]);
});

test("a load more that joins a running one is replaced by the refresh asked for between", async () => {
  const history = server();
  const gate = Effect.runSync(Deferred.make<void>());
  const asked = Effect.runSync(Deferred.make<void>());
  let held = false;
  await using runtime = await startWith({
    ...history,
    page: (cursor) => {
      const answer = history.page(cursor);
      return held && cursor > 0
        ? Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.andThen(answer)
          )
        : answer;
    },
  });
  const feed = runtime.handle(Feed);
  const { result } = await Effect.runPromise(feed.read);

  held = true;
  const first = loadMore(runtime);
  await Effect.runPromise(Deferred.await(asked));
  history.rows.unshift("new");
  await Effect.runPromise(feed.validity.invalidate);
  const second = loadMore(runtime);
  // Lets the second call join before the running one is let go.
  await new Promise((resolve) => setTimeout(resolve, 10));
  Effect.runSync(Deferred.succeed(gate, undefined));
  await Promise.all([first, second]);
  await Effect.runPromise(Testing.settle(runtime));

  expect(peek(runtime, result.$rows)).toEqual(["new", "a"]);
});

test("a later page supersedes an earlier one only on a loaded archive", async () => {
  const pages = async (loaded: boolean) => {
    await using runtime = await startWith();
    const archive = runtime.handle(Archive);
    if (loaded) {
      await Effect.runPromise(archive.read);
    }
    const exits = await Promise.all([showPage(runtime, 1), showPage(runtime, 2)]);
    const { result } = await Effect.runPromise(archive.read);
    return { exits: exits.map((exit) => exit._tag), rows: peek(runtime, result.$rows) };
  };

  expect(await pages(true)).toEqual({ exits: ["Interrupted", "Success"], rows: ["e"] });
  expect(await pages(false)).toEqual({ exits: ["Success", "Success"], rows: ["e"] });
});

test("a page number is a param, and a refresh lands that page", async () => {
  await using runtime = await startWith();
  const { result } = await Effect.runPromise(runtime.handle(Archive).read);

  await showPage(runtime, 1);
  expect(peek(runtime, result.$rows)).toEqual(["c", "d"]);
});

test("an answered write shows at the next read", async () => {
  await using runtime = await startWith();
  const outbox = runtime.handle(Outbox);
  const { result } = await Effect.runPromise(outbox.read);

  expect(await Effect.runPromise(outbox.operations.send("hello"))).toBe("sent");
  await Effect.runPromise(outbox.read);
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, result.$sent)).toEqual(["hello", "a"]);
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

test("a booking whose charge fails releases its own seat and no other", async () => {
  await using runtime = await startWith();
  const { result: seats } = await Effect.runPromise(runtime.handle(Seats).read);
  const { result: wallet } = await Effect.runPromise(runtime.handle(Wallet).read);
  const book = (id: string, price: number) =>
    Frond.runEffect(runtime.workflow(Book, { id, price }));

  expect(await book("first", 4)).toMatchObject({ _tag: "Success" });
  expect(await book("second", 100)).toMatchObject({ _tag: "Failure" });
  await Effect.runPromise(Testing.settle(runtime));
  expect(peek(runtime, seats.$held)).toEqual(["first"]);
  expect(peek(runtime, wallet.$balance)).toBe(6);
});
