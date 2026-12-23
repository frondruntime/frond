/// <reference types="bun" />
// Backs the samples in docs/public/work/recipes.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { type Box, Realm } from "@frondruntime/sorus";
import { Deferred, Effect } from "effect";
import { Archive, Delivery, Feed, History, loadMore, type Page, showPage } from "./recipes";
import { Book, Seats, Wallet } from "./recipes.booking";

// A server whose rows are two to a page.
const server = () => {
  const rows = ["a", "b", "c", "d", "e"];
  return {
    rows,
    page: (cursor: number): Effect.Effect<Page> =>
      Effect.sync(() => ({
        rows: rows.slice(cursor * 2, cursor * 2 + 2),
        next: (cursor + 1) * 2 < rows.length ? cursor + 1 : undefined,
      })),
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

test("a status outside the protocol fails the call and is reported", async () => {
  await using runtime = await startWith();
  const delivery = runtime.handle(Delivery);

  expect(await Effect.runPromise(delivery.operations.parse("queued"))).toBe("queued");
  const outcome = await Frond.runEffect(delivery.operations.parse("lost"));
  expect(outcome).toMatchObject({
    _tag: "Failure",
    error: { _tag: "ProtocolViolation", status: "lost" },
  });
  await Effect.runPromise(Testing.settle(runtime));
  expect(runtime.reported.length).toBe(1);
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
