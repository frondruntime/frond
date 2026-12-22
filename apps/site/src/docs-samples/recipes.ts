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
  readonly post: (text: string) => Effect.Effect<void>;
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
          context.update((read, write) => {
            write(context.result.$rows, [...read(context.result.$rows), ...page.rows]);
            write(context.result.$next, page.next);
          });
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

// #region unknown
class Outbox extends Frond.Node(
  {
    name: "Outbox",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $sent: Box<Page["rows"]> }>(),
    resultValidity: { policy: "manual" },
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { rows } = yield* (yield* History).page(0);
        return { $sent: Box.make(context.realm, rows) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { rows } = yield* (yield* History).page(0);
        context.update((_read, write) => write(context.result.$sent, rows));
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      send: Frond.Operation(
        function* (context, text: string) {
          const history = yield* History;
          // Bounded inside the body: past the operation's own timeout the call fails and marks nothing.
          const answer = yield* Frond.timeout(history.post(text), "5 seconds").pipe(
            Effect.as("sent" as const),
            Effect.catchTag("TimedOut", () => Effect.succeed("unknown" as const))
          );
          // Answered or not, the server holds the list: the next read asks it.
          yield* context.validity.invalidate;
          return answer;
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}
// #endregion

// #region violation
// The app's tracker, for what a body answers as a value and Frond therefore never reports.
const Violation = Context.Reference<(message: string) => Effect.Effect<void>>("app/Violation", {
  defaultValue: () => (message) => Effect.logError(message),
});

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
          yield* (yield* Violation)("delivery status outside the protocol");
          return "unknown";
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

// #endregion

export type { Page };
export { Archive, Delivery, Feed, History, loadMore, Outbox, showPage, Violation };
