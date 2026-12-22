# Recipes

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/recipes.md.

Sections: Load more by cursor, Pages by number, A write whose outcome is unknown, A protocol violation answered as a value, A confirmation over two nodes, Clear a node when its screen is left, See also.

## Load more by cursor

The first page lands in the acquire, `loadMore` appends the next one, and the refresh of a stale list starts over from the first page. A node runs one call at a time, so a `loadMore` and a refresh never run together. Which runs first is not always the order they were asked in: a `loadMore` made while another runs or waits joins it, ahead of a refresh asked for in between, and that refresh then replaces the rows that call appended.

```ts
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";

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
```

A caller reads before `loadMore`: the read of a stale list starts its refresh, and a `loadMore` that joins no earlier one waits behind it. With no read and no watcher no refresh starts, and `loadMore` appends a new page to the old ones of a list that stays `Stale`: a row the server has since pushed onto that page shows twice. It does the same after a refresh that failed, until the next `invalidate` ([Validity](validity.md)).

## Pages by number

The page number is a param, so a refresh aimed at it replaces the rows ([Params and refresh](https://frondruntime.dev/docs/nodes/refresh)). On a loaded archive, a later page asked for while a refresh runs supersedes it, and the earlier call answers `Interrupted`. An archive that holds nothing acquires instead, which no page request supersedes: a second page asked for meanwhile loads after it, and both calls succeed.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";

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
```

## A write whose outcome is unknown

A request that did not answer may still have written. The body bounds the request, answers `"unknown"` as a value, and marks the list stale whether or not the request answered, so the next read asks the server. A write the server has not applied by then is missing from that read. The bound sits inside the operation's own `timeout`: a call that times out fails, and a failed call's `context.validity.invalidate` marks nothing ([Validity](validity.md)). The same holds when every caller leaves, so after either the caller runs `handle.validity.invalidate`.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";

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
```

## A protocol violation answered as a value

Frond reports only failures that leave a body. A body that folds an answer outside the protocol into a value records it first, in the app's own tracker.

```ts
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";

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
```

## A confirmation over two nodes

Each step is one node's operation, and `recover` puts right the step that landed ([Workflows](workflows.md)). Each booking takes a new `id`, so `recover` undoes its own run's step and no other's. A run of the same input joins one in flight.

```ts
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect } from "effect";

class Seats extends Frond.Node(
  {
    name: "Seats",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $held: Box<ReadonlyArray<string>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          $held: Box.make<ReadonlyArray<string>>(context.realm, []),
        });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      hold: Frond.Operation(
        function* (context, booking: string) {
          yield* Effect.void;
          context.update((read, write) =>
            write(context.result.$held, [...read(context.result.$held), booking])
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
      // Frees this booking's seat alone, and does nothing when its hold never landed.
      release: Frond.Operation(
        function* (context, booking: string) {
          yield* Effect.void;
          context.update((read, write) =>
            write(
              context.result.$held,
              read(context.result.$held).filter((held) => held !== booking)
            )
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
    },
  }
) {}

class Wallet extends Frond.Node(
  {
    name: "Wallet",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $balance: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $balance: Box.make(context.realm, 10) });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      charge: Frond.Operation(
        function* (context, price: number) {
          const balance = Realm.untracked(context.realm, (read) => read(context.result.$balance));
          if (price > balance) {
            return yield* Effect.fail("insufficient funds" as const);
          }
          context.update((_read, write) => write(context.result.$balance, balance - price));
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

const Book = Frond.Workflow.define({
  name: "Book",
  // `id` is new for each booking, so a run's `recover` can name the seat that run held.
  program: (runtime, booking: { readonly id: string; readonly price: number }) =>
    Effect.gen(function* () {
      yield* runtime.handle(Seats).operations.hold(booking.id);
      yield* runtime.handle(Wallet).operations.charge(booking.price);
    }),
  recover: (_cause, runtime, booking) => runtime.handle(Seats).operations.release(booking.id),
});
```

## Clear a node when its screen is left

The route evicts the node when it is left, and again on entry before anything reads it, so the next visit reads it again. Entry needs its own eviction because a `key` that remounts the route commits the new visit before the old one's has run. The effect sits above the `Suspense` boundary of the component that reads the node: an eviction from the reading component's own cleanup loops under `StrictMode`, since each cleanup evicts and each suspended render reads again. The eviction on leaving waits one microtask because `StrictMode` runs a cleanup and then the effect again at once, which is not leaving. An evict ends the incarnation for every reader and dependent, so this fits a node only this screen reads.

The rows render only after the entry's eviction answers, so a visit starts no read before React has committed it: a transition into the route that is abandoned first loads nothing. Entry also discards what the node already holds, so a `Feed` warmed ahead of the visit is read twice, and a hidden `Activity` pre-render of the route starts no read. Never put the route under a `Preload` or a `useNode` of `Feed`: under `StrictMode` the entry's eviction and that reader restart each other, and the node is read without end.

```tsx
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Feed } from "./recipes";

const FeedRows = () => {
  const rows = useValue(useNode(Feed).result.$rows);
  return (
    <ul>
      {rows.map((row) => (
        <li key={row}>{row}</li>
      ))}
    </ul>
  );
};

// The route does not read the node, so it is mounted while its rows still load.
const FeedRoute = () => {
  const handle = useHandle(Feed);
  const onScreen = useRef<typeof handle>(undefined);
  const [cleared, setCleared] = useState<typeof handle>();
  useEffect(() => {
    onScreen.current = handle;
    let entering = true;
    // Nothing reads until what an earlier visit left behind is gone.
    void Frond.runEffect(handle.evict).then(() => {
      // An eviction can answer after its effect was cleaned up, as a hidden `Activity` does.
      if (entering) {
        setCleared(handle);
      }
    });
    return () => {
      entering = false;
      onScreen.current = undefined;
      setCleared(undefined);
      // `StrictMode` runs the effect again at once, before this microtask.
      queueMicrotask(() => {
        if (onScreen.current !== handle) {
          void Frond.runEffect(handle.evict);
        }
      });
    };
  }, [handle]);
  return <Suspense fallback="Loading">{cleared === handle ? <FeedRows /> : "Loading"}</Suspense>;
};
```

## See also

- [Validity](validity.md): what marks a value stale and what refreshes it
- [Operations](operations.md): admission, timeouts, and what a failed call leaves
- [Workflows](workflows.md): `recover` and how runs queue
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): what an evict ends
