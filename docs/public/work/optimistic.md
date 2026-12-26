---
title: Optimistic operations
description: Read when a change should show before the server confirms it, such as a like or a sent message, and go back if the server refuses.
---

## Example

`Likes` holds a message's like count. Its `like` operation opens a visible Sorus stage
([Stages](https://sorus.frondruntime.dev/docs/state/stages)) with `{ optimistic: true }`: every
reader sees the guess at once, and the server's count replaces it as the stage lands.

<!-- region optimistic.ts#likes -->

## Rules

- Write the guess with `Frond.Journal.update` before the first request, because it shows only from that write, and a call waiting for the lane shows nothing until its body runs. Make the request and write the server's answer in the same section, because the stage's writes land together and the answer then replaces the guess.
- Show a refused change from the call's outcome, because a guess whose section fails is taken back as it fails, with no event. A guess whose call ends early, by a timeout, an interruption, or its last caller leaving, is taken back when its section ends: a caller that left can have its answer while the section's interruption cleanup still runs and the guess still shows.
- Pass `optimistic` only to a stage opened directly in the body. A stage inside another shows through its parent, and passing the option there is a defect.
- Keep a stage hidden if its recipe guards on another node's value, because an optimistic recipe reads that node's pending guesses and can throw on one that later drops. The stage then stops showing at once, the throw reaches the realm's `onError`, and the call answers that defect however the body ended, a success included.

## Answers

| Call | Answers |
| --- | --- |
| `{ optimistic: true }` | An option of `Frond.Journal.stage` ([Operations](./operations.md)): the stage's writes show to every read while its section runs, over the visible stages opened before it in the realm. A refresh takes no such option. |

## See also

- [Operations](./operations.md): admission, timeouts, and journal stages
- [Choosing the body](./choosing.md): where an optimistic change belongs
