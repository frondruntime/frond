# Recipes

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/recipes.md.

Sections: Load more by cursor, Pages by number, An answer outside the protocol, A confirmation over two nodes, Clear a node when its screen is left, A state machine held by a node, Write this instead, See also.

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

## An answer outside the protocol

A status the protocol does not name is a failure, not a value such as `"unknown"`: Frond reports only failures that leave a body, so a value hides it from the tracker and makes every caller check for it. The failure names the offending value as a reported field.

A write that did not answer is not this case: mark what it may have changed stale and let the next read ask the server ([Server data](server-data.md)).

```ts
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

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
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) =>
              write(context.result.$held, [...read(context.result.$held), booking])
            )
          );
        },
        { admission: "join", timeout: "10 seconds" }
      ),
      // Frees this booking's seat alone, and does nothing when its hold never landed.
      release: Frond.Operation(
        function* (context, booking: string) {
          yield* Effect.void;
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) =>
              write(
                context.result.$held,
                read(context.result.$held).filter((held) => held !== booking)
              )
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
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) =>
              write(context.result.$balance, balance - price)
            )
          );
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

## A state machine held by a node

A flow with steps, such as an invite that is idle, sending, then sent, is a [Sorus Machine](https://sorus.frondruntime.dev/docs/machines/machines) (`@frondruntime/sorus-machine@next`) the node's acquire makes on `context.realm`. `Machine.attachScoped` holds its runner in the acquire's scope, so an evict or `stop` detaches the runner and interrupts a delivery in flight. The runner gets what it needs from a `Context.Reference`, and its `onCrash` names the event that ends the wait when a delivery dies. A delivery that stalls needs its own deadline, since a crash event fires only when the runner dies.

`InviteFlow` is a machine of three states, `Idle`, `Sending { attempt }`, and `Sent { code }`: `Send` moves `Idle` to `Sending` and asks for a `Deliver` command, whose reply `Delivered` or `Failed` moves it on, and a reply for another attempt is ignored as stale. Its table, with the spec and handlers beside it in the sample file:

```ts
import { Machine } from "@frondruntime/sorus-machine";

export const definition = Machine.definition(spec, {
  Idle: {
    Send: Machine.handle({ to: ["Sending"], commands: ["Deliver"] }),
    Delivered: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
  },
  Sending: {
    Send: Machine.reject("busy"),
    Delivered: Machine.handle({ to: ["Sent"], ignore: ["stale"] }),
    Failed: Machine.handle({ to: ["Idle"], ignore: ["stale"] }),
  },
  Sent: {
    Send: Machine.reject("sent"),
    Delivered: Machine.ignore("late"),
    Failed: Machine.ignore("late"),
  },
});
```

An operation sends the event outside any journal stage, since a send inside a stage recipe throws, and answers the state the send left. The table decides what a second tap does: here `Sending` refuses `Send` as `busy`, which `$last` shows, so the operation needs no flag of its own.

```ts
import { Frond } from "@frondruntime/core";
import { Machine } from "@frondruntime/sorus-machine";
import { Context, Effect } from "effect";

// How the app delivers an invite. The host and each test provide it.
export const DeliverInvite = Context.Reference<(roomId: string) => Effect.Effect<string, Error>>(
  "app/DeliverInvite",
  { defaultValue: () => () => Effect.die("app/DeliverInvite is not provided") }
);

// The machine lives as long as the node: the acquire makes it on the runtime's realm, and its
// scope holds the runner, so an evict or `stop` detaches it and interrupts a delivery in flight.
export class Invite extends Frond.Node(
  {
    name: "Invite",
    key: Frond.Key.structure<{ readonly roomId: string }>(),
    result: Frond.Result.type<InviteFlow>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const flow = InviteFlow.make(context.realm, { _tag: "Idle" });
        const deliver = yield* DeliverInvite;
        yield* Machine.attachScoped(flow, {
          // A delivery that stalls fails after 30 seconds, so a wait always ends.
          run: (command) =>
            deliver(context.key.roomId).pipe(
              Effect.timeoutOrElse({
                duration: "30 seconds",
                orElse: () => Effect.fail(new Error("timed out")),
              }),
              Effect.matchEffect({
                onSuccess: (code) =>
                  Effect.sync(() =>
                    flow.send({ _tag: "Delivered", attempt: command.attempt, code })
                  ),
                onFailure: (error) =>
                  Effect.sync(() =>
                    flow.send({ _tag: "Failed", attempt: command.attempt, error: error.message })
                  ),
              })
            ),
          // A delivery that dies sends Failed too.
          onCrash: (command) => ({ _tag: "Failed", attempt: command.attempt, error: "crashed" }),
        });
        return flow;
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      // A send moves the machine outside any journal stage: the move lands at once, and the
      // operation answers the state it left. A second tap while it waits is the table's to refuse.
      send: Frond.Operation(
        function* (context) {
          const flow = context.result;
          return yield* Effect.sync(() => {
            const state = flow.peek();
            flow.send({
              _tag: "Send",
              attempt: state._tag === "Sending" ? state.attempt : Date.now(),
            });
            return flow.peek()._tag;
          });
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

`Machine.check` reads the table: every state is reachable, every state can reach `Sent`, and the crash event `Failed` ends the wait in `Sending`. A new state that waits fails the test until its crash event is named.

```ts
import { expect, test } from "bun:test";
import { Machine } from "@frondruntime/sorus-machine";
import { definition } from "./machine";

test("every state of the invite is reachable, ends, and stops waiting on a crash", () => {
  expect(
    Machine.check(definition, { initial: "Idle", final: ["Sent"], crashed: { Sending: "Failed" } })
  ).toEqual({ unreachable: [], stuck: [], waitsForever: [] });
});
```

## Write this instead

Habits from other state libraries, and what Frond does in their place.

| Writing this | Write instead |
| --- | --- |
| A fetch in a component effect, its answer kept in component state | A node whose `acquire` loads it, read with `useNode` |
| An `isLoading` flag and an `error` field beside the data | The node's `Frond.State`, through `useNodeRead`, or `useNode` under Suspense and an error boundary |
| A cache key invalidated after a mutation | `Effect.ensuring(Frond.Journal.invalidate)` around the request, outside any stage, in the loading node's operation |
| A `refetch()` call after a write | The next read, which refreshes a stale node |
| A second store kept in step with the first | A `Computed` over the first |
| A client or SDK built at module level | A `Context.Reference`, or a node whose acquire opens and closes it |
| `async` methods or Effects on the node class | An operation, which calls functions returning Effects on the acquire's result |
| `try`/`catch` around a call | A typed failure from `Frond.Failure.Tagged`, caught by tag or left to report |
| A timeout of its own around an acquire's, refresh's, or operation's request | That body's `timeout` option |
| A status such as `"unknown"` returned for a bad answer | A failure that reports |

## See also

- [Validity](validity.md): what marks a value stale and what refreshes it
- [Operations](operations.md): admission, timeouts, and what a failed call leaves
- [Workflows](workflows.md): `recover` and how runs queue
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): what an evict ends
