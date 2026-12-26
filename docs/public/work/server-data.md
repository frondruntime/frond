---
title: Server data
description: Read when a node loads data from a server, or when a screen changes data the server holds and other nodes show.
---

## Load server data

`Tasks` loads the list once in its `acquire`, keeps the rows in a box, and derives the open count from them with a `Computed`. Its validity is `manual`, so a change made anywhere can say the list is out of date, and its `refresh` loads it again into the same box. `TaskServer` is a reference the host provides around start ([Services and SDKs](../nodes/services.md)).

<!-- region server.ts#load -->

## Change server data

The write belongs to a node that acts, not to the node that shows the data. `TaskActions` reads `Tasks` as a dependency and pipes the request through `Effect.ensuring` of the dependency view's `validity.invalidate`. The mark lands whether the request answers, fails, times out, or loses its caller, because a request that did not answer may still have written. A watched `Tasks` starts its refresh at once; an unwatched one starts it at its next read, which serves the held rows meanwhile. A refresh already running when the mark lands fetched before it, so another starts once it lands ([Validity](./validity.md)).

<!-- region server.ts#change -->

The caller gets a typed failure, `Unreachable` or `TimedOut`, and no answer to decode: a write with no reply needs no "unknown" result. A screen that must show the change before the server confirms it opens its stage optimistic ([Optimistic operations](./optimistic.md)).

## Pitfalls

| Writing this | Does this | Write instead |
| --- | --- | --- |
| The write as an operation of `Tasks` that says `Frond.Journal.invalidate` in its stage | Marks nothing when the section fails, times out, or loses its caller: a word in a stage lands only with the stage | An acting node's operation, marking `Tasks` through `Effect.ensuring` of its dependency view |
| `Frond.timeout` around the only request of an acquire, refresh, or operation | Bounds the same request twice and hides which bound fired | The body's own `timeout` option |
| A second box for the open count, written next to the rows | Drifts from the rows the first time one write is missed | A `Computed` over the rows |
| Rows held as a plain field of the result | Keeps the first rows: the result object stays for the incarnation, and a refresh changes it only through its boxes | A box, written with `context.update` |
| The write as a workflow | Runs one workflow at a time with no timeout of its own, so a request that hangs holds every later run | An operation, as above |

A result that is a Sorus model decodes the server's answer before `context.update` and restores it inside ([Params and refresh](../nodes/refresh.md), [Sorus](https://sorus.frondruntime.dev/docs/)).

## See also

- [Validity](./validity.md): what marks a value stale and what refreshes it
- [Choosing the body](./choosing.md): which body does which work
- [Services and SDKs](../nodes/services.md): providing the server client
