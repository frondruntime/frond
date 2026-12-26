---
title: Recipes
description: Read when paging a list, failing on an answer outside the protocol, confirming across two nodes, clearing a node when its screen is left, holding a state machine in a node, or checking a habit against what Frond does instead.
---

## Load more by cursor

The first page lands in the acquire, `loadMore` appends the next one, and the refresh of a stale list starts over from the first page. A node runs one call at a time, so a `loadMore` and a refresh never run together. Which runs first is not always the order they were asked in: a `loadMore` made while another runs or waits joins it, ahead of a refresh asked for in between, and that refresh then replaces the rows that call appended.

<!-- region recipes.ts#cursor -->

A caller reads before `loadMore`: the read of a stale list starts its refresh, and a `loadMore` that joins no earlier one waits behind it. With no read and no watcher no refresh starts, and `loadMore` appends a new page to the old ones of a list that stays `Stale`: a row the server has since pushed onto that page shows twice. It does the same after a refresh that failed, until the next `invalidate` ([Validity](./validity.md)).

## Pages by number

The page number is a param, so a refresh aimed at it replaces the rows ([Params and refresh](../nodes/refresh.md)). On a loaded archive, a later page asked for while a refresh runs supersedes it, and the earlier call answers `Interrupted`. An archive that holds nothing acquires instead, which no page request supersedes: a second page asked for meanwhile loads after it, and both calls succeed.

<!-- region recipes.ts#pages -->

## An answer outside the protocol

A status the protocol does not name is a failure, not a value such as `"unknown"`: Frond reports only failures that leave a body, so a value hides it from the tracker and makes every caller check for it. The failure names the offending value as a reported field.

A write that did not answer is not this case: mark what it may have changed stale and let the next read ask the server ([Server data](./server-data.md)).

<!-- region recipes.ts#violation -->

## A confirmation over two nodes

Each step is one node's operation, and `recover` puts right the step that landed ([Workflows](./workflows.md)). Each booking takes a new `id`, so `recover` undoes its own run's step and no other's. A run of the same input joins one in flight.

<!-- region recipes.booking.ts#confirm -->

## Clear a node when its screen is left

The route evicts the node when it is left, and again on entry before anything reads it, so the next visit reads it again. Entry needs its own eviction because a `key` that remounts the route commits the new visit before the old one's has run. The effect sits above the `Suspense` boundary of the component that reads the node: an eviction from the reading component's own cleanup loops under `StrictMode`, since each cleanup evicts and each suspended render reads again. The eviction on leaving waits one microtask because `StrictMode` runs a cleanup and then the effect again at once, which is not leaving. An evict ends the incarnation for every reader and dependent, so this fits a node only this screen reads.

The rows render only after the entry's eviction answers, so a visit starts no read before React has committed it: a transition into the route that is abandoned first loads nothing. Entry also discards what the node already holds, so a `Feed` warmed ahead of the visit is read twice, and a hidden `Activity` pre-render of the route starts no read. Never put the route under a `Preload` or a `useNode` of `Feed`: under `StrictMode` the entry's eviction and that reader restart each other, and the node is read without end.

<!-- region recipes.leave.tsx#leave -->

## A state machine held by a node

A flow with steps, such as an invite that is idle, sending, then sent, is a [Sorus Machine](https://sorus.frondruntime.dev/docs/machines/machines) (`@frondruntime/sorus-machine@next`) the node's acquire makes on `context.realm`. `Machine.attachScoped` holds its runner in the acquire's scope, so an evict or `stop` detaches the runner and interrupts a delivery in flight. The runner gets what it needs from a `Context.Reference`, and its `onCrash` names the event that ends the wait when a delivery dies. A delivery that stalls needs its own deadline, since a crash event fires only when the runner dies.

`InviteFlow` is a machine of three states, `Idle`, `Sending { attempt }`, and `Sent { code }`: `Send` moves `Idle` to `Sending` and asks for a `Deliver` command, whose reply `Delivered` or `Failed` moves it on, and a reply for another attempt is ignored as stale. Its table, with the spec and handlers beside it in the sample file:

<!-- region machine.ts#table -->

An operation sends the event outside any journal stage, since a send inside a stage recipe throws, and answers the state the send left. The table decides what a second tap does: here `Sending` refuses `Send` as `busy`, which `$last` shows, so the operation needs no flag of its own.

<!-- region machine.ts#machine -->

`Machine.check` reads the table: every state is reachable, every state can reach `Sent`, and the crash event `Failed` ends the wait in `Sending`. A new state that waits fails the test until its crash event is named.

<!-- region machine.test.ts#check -->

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

- [Validity](./validity.md): what marks a value stale and what refreshes it
- [Operations](./operations.md): admission, timeouts, and what a failed call leaves
- [Workflows](./workflows.md): `recover` and how runs queue
- [Lifetime and cleanup](../failures/lifetime.md): what an evict ends
