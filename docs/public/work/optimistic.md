---
title: Optimistic operations
description: Read when a change should show before the server confirms it, such as a like or a sent message, and go back if the server refuses.
---

## Example

`Likes` holds a message's like count. Its `like` operation is declared `optimistic: true`: the
count goes up as the body writes its guess, and the server's count replaces it when the call
lands. The operation opens a visible Sorus stage
([Stages](https://sorus.frondruntime.dev/docs/state/stages)) in place of the hidden one.

<!-- region optimistic.ts#likes -->

## Rules

- Write the guess with `context.update` before the first request, because it shows only from that write, and a call waiting for the lane shows nothing until its body runs.
- Write the server's answer in a second `context.update`, because the call's writes land together and the answer then replaces the guess.
- Show a refused change from the call's outcome, because a guess that does not land, one whose last caller left included, is taken back with no event.
- Omit `optimistic` on an operation whose recipe guards on another node's value, because an optimistic recipe reads that node's pending guesses and can throw on one that later drops.

## Answers

| Call | Answers |
| --- | --- |
| `optimistic: true` | An option of `Frond.Operation` ([Operations](./operations.md)): the body's `context.update` writes show to every read while it runs, over the visible stages opened before it in the realm. A refresh takes no such option. |

## See also

- [Operations](./operations.md): admission, timeouts, and `context.update`
- [Choosing the body](./choosing.md): where an optimistic change belongs
