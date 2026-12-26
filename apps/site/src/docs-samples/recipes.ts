// Printed by docs/public/work/recipes.md.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

interface Page {
  readonly rows: ReadonlyArray<string>;
  readonly next: number | undefined;
}

// What the app reads and writes over the wire. The host and each test provide it.
const History = Context.Reference<{
  readonly page: (cursor: number) => Effect.Effect<Page>;
}>("app/History", {
  defaultValue: () => {
    throw new Error("app/History is not provided: provide it around Frond.Runtime.start");
  },
});

// #region cursor
class Feed extends Frond.Node(
  {
    name: "Feed",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rows: Box<Page["rows"]>; $next: Box<Page["next"]> }>(),
    resultValidity: { policy: "manual" },
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const first = yield* (yield* History).page(0);
        return {
          $rows: Box.make(context.realm, first.rows),
          $next: Box.make(context.realm, first.next),
        };
      },
      { timeout: "10 seconds" }
    ),
    // A stale list starts over from its first page.
    refresh: Frond.Refresh(
      function* (context) {
        const first = yield* (yield* History).page(0);
        context.update((_read, write) => {
          write(context.result.$rows, first.rows);
          write(context.result.$next, first.next);
        });
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      loadMore: Frond.Operation(
        function* (context) {
          const cursor = Realm.untracked(context.realm, (read) => read(context.result.$next));
          if (cursor === undefined) {
            return;
          }
          const page = yield* (yield* History).page(cursor);
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$rows, [...read(context.result.$rows), ...page.rows]);
              write(context.result.$next, page.next);
            })
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
    },
  }
) {}

// The read starts the refresh of a stale list, which a new `loadMore` waits behind.
const loadMore = (runtime: Frond.Runtime) => {
  const feed = runtime.handle(Feed);
  return Frond.runEffect(Effect.andThen(feed.read, feed.operations.loadMore()));
};
// #endregion

// #region pages
class Archive extends Frond.Node(
  {
    name: "Archive",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rows: Box<Page["rows"]> }>(),
    params: Frond.Params(() => ({ page: 0 })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { rows } = yield* (yield* History).page(context.params.page);
        return { $rows: Box.make(context.realm, rows) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { rows } = yield* (yield* History).page(context.params.page);
        context.update((_read, write) => write(context.result.$rows, rows));
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

const showPage = (runtime: Frond.Runtime, page: number) =>
  Frond.runEffect(runtime.handle(Archive).refresh({ page }));
// #endregion

// #region violation
// An answer outside the protocol is a failure, reported with its offending value; the caller's
// state stays as it was. Never fold it into a value such as "unknown", which every caller must
// then check and which nothing reports.
class ProtocolViolation extends Frond.Failure.Tagged("ProtocolViolation")<{
  readonly status: string;
}>({ recovery: "terminal", report: "report", fields: ["status"] }) {}

class Delivery extends Frond.Node(
  { name: "Delivery", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("courier");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      parse: Frond.Operation(
        function* (_context, status: string) {
          if (status === "sent" || status === "queued") {
            return status;
          }
          return yield* new ProtocolViolation({ status });
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

// #endregion

export type { Page };
export { Archive, Delivery, Feed, History, loadMore, ProtocolViolation, showPage };
