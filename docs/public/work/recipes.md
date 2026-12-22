---
title: Recipes
description: Read when paging a list, handling a write that did not answer, recording a protocol violation, confirming across two nodes, or clearing a node when its screen is left.
---

## Load more by cursor

The first page lands in the acquire, `loadMore` appends the next one, and the refresh of a stale list starts over from the first page. A node runs one call at a time, so a `loadMore` and a refresh never run together. Which runs first is not always the order they were asked in: a `loadMore` made while another runs or waits joins it, ahead of a refresh asked for in between, and that refresh then replaces the rows that call appended.

<!-- region recipes.ts#cursor -->

A caller reads before `loadMore`: the read of a stale list starts its refresh, and a `loadMore` that joins no earlier one waits behind it. With no read and no watcher no refresh starts, and `loadMore` appends a new page to the old ones of a list that stays `Stale`: a row the server has since pushed onto that page shows twice. It does the same after a refresh that failed, until the next `invalidate` ([Validity](./validity.md)).

## Pages by number

The page number is a param, so a refresh aimed at it replaces the rows ([Params and refresh](../nodes/refresh.md)). On a loaded archive, a later page asked for while a refresh runs supersedes it, and the earlier call answers `Interrupted`. An archive that holds nothing acquires instead, which no page request supersedes: a second page asked for meanwhile loads after it, and both calls succeed.

<!-- region recipes.ts#pages -->

## A write whose outcome is unknown

A request that did not answer may still have written. The body bounds the request, answers `"unknown"` as a value, and marks the list stale whether or not the request answered, so the next read asks the server. A write the server has not applied by then is missing from that read. The bound sits inside the operation's own `timeout`: a call that times out fails, and a failed call's `context.validity.invalidate` marks nothing ([Validity](./validity.md)). The same holds when every caller leaves, so after either the caller runs `handle.validity.invalidate`.

<!-- region recipes.ts#unknown -->

## A protocol violation answered as a value

Frond reports only failures that leave a body. A body that folds an answer outside the protocol into a value records it first, in the app's own tracker.

<!-- region recipes.ts#violation -->

## A confirmation over two nodes

Each step is one node's operation, and `recover` puts right the step that landed ([Workflows](./workflows.md)). Each booking takes a new `id`, so `recover` undoes its own run's step and no other's. A run of the same input joins one in flight.

<!-- region recipes.booking.ts#confirm -->

## Clear a node when its screen is left

The route evicts the node when it is left, and again on entry before anything reads it, so the next visit reads it again. Entry needs its own eviction because a `key` that remounts the route commits the new visit before the old one's has run. The effect sits above the `Suspense` boundary of the component that reads the node: an eviction from the reading component's own cleanup loops under `StrictMode`, since each cleanup evicts and each suspended render reads again. The eviction on leaving waits one microtask because `StrictMode` runs a cleanup and then the effect again at once, which is not leaving. An evict ends the incarnation for every reader and dependent, so this fits a node only this screen reads.

The rows render only after the entry's eviction answers, so a visit starts no read before React has committed it: a transition into the route that is abandoned first loads nothing. Entry also discards what the node already holds, so a `Feed` warmed ahead of the visit is read twice, and a hidden `Activity` pre-render of the route starts no read. Never put the route under a `Preload` or a `useNode` of `Feed`: under `StrictMode` the entry's eviction and that reader restart each other, and the node is read without end.

<!-- region recipes.leave.tsx#leave -->

## See also

- [Validity](./validity.md): what marks a value stale and what refreshes it
- [Operations](./operations.md): admission, timeouts, and what a failed call leaves
- [Workflows](./workflows.md): `recover` and how runs queue
- [Lifetime and cleanup](../failures/lifetime.md): what an evict ends
