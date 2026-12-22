---
title: Recipes
description: Read when paging a list, handling a write that did not answer, recording a protocol violation, confirming across two nodes, or clearing a node when its screen is left.
---

## Load more by cursor

The first page lands in the acquire, `loadMore` appends the next one, and the refresh of a stale list starts over from the first page. A node runs one call at a time, so a `loadMore` never interleaves with a refresh.

<!-- region recipes.ts#cursor -->

A caller reads before `loadMore`: the read of a stale list starts its refresh, and `loadMore` waits behind it. With no read and no watcher no refresh starts, and `loadMore` appends a new page to the old ones of a list that stays `Stale`: a row the server has since pushed onto that page shows twice. It does the same after a refresh that failed, until the next `invalidate` ([Validity](./validity.md)).

## Pages by number

The page number is a param, so a refresh aimed at it replaces the rows, and a later page asked for while one loads supersedes it ([Params and refresh](../nodes/refresh.md)).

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

An effect cleanup evicts the node, and the next mount reads it again. An evict ends the incarnation for every reader and dependent, so this fits a node only this screen reads. Under React's `StrictMode` the cleanup also runs right after every mount, so in development every visit loads the node twice, and the screen can briefly show the evicted incarnation's values.

<!-- region recipes.leave.tsx#leave -->

## See also

- [Validity](./validity.md): what marks a value stale and what refreshes it
- [Operations](./operations.md): admission, timeouts, and what a failed call leaves
- [Workflows](./workflows.md): `recover` and how runs queue
- [Lifetime and cleanup](../failures/lifetime.md): what an evict ends
