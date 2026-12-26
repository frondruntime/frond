# Optimistic operations

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/optimistic.md.

## Example

`Likes` holds a message's like count. Its `like` operation opens a visible Sorus stage
([Stages](https://sorus.frondruntime.dev/docs/state/stages)) with `{ optimistic: true }`: every
reader sees the guess at once, and the server's count replaces it as the stage lands.

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Context, Effect } from "effect";

/** The server refused the like, such as for a deleted message. */
class LikeRefused extends Frond.Failure.Tagged("LikeRefused")({
  recovery: "none",
  report: "expected",
}) {}

// How the app sends a like. The host and each test provide it; it answers the server's count.
const SendLike = Context.Reference<(messageId: string) => Effect.Effect<number, LikeRefused>>(
  "app/SendLike",
  {
    defaultValue: () => {
      throw new Error("app/SendLike is not provided: provide it around Frond.Runtime.start");
    },
  }
);

class Likes extends Frond.Node(
  {
    name: "Likes",
    key: Frond.Key.structure<{ readonly messageId: string }>(),
    result: Frond.Result.type<{ $count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $count: Box.make(context.realm, 0) });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      like: Frond.Operation(
        function* (context) {
          return yield* Frond.Journal.stage(
            (stage) =>
              Effect.gen(function* () {
                yield* Frond.Journal.update(stage, (read, write) =>
                  write(context.result.$count, read(context.result.$count) + 1)
                );
                const count = yield* (yield* SendLike)(context.key.messageId);
                yield* Frond.Journal.update(stage, (_read, write) =>
                  write(context.result.$count, count)
                );
              }),
            { optimistic: true }
          );
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
```

## Rules

- Write the guess with `Frond.Journal.update` before the first request, because it shows only from that write, and a call waiting for the lane shows nothing until its body runs. Make the request and write the server's answer in the same section, because the stage's writes land together and the answer then replaces the guess.
- Show a refused change from the call's outcome, because a guess whose section fails is taken back as it fails, with no event. A guess whose call ends early, by a timeout, an interruption, or its last caller leaving, is taken back when its section ends: a caller that left can have its answer while the section's interruption cleanup still runs and the guess still shows.
- Pass `optimistic` only to a stage opened directly in the body. A stage inside another shows through its parent, and passing the option there is a defect.
- Keep a stage hidden if its recipe guards on another node's value, because an optimistic recipe reads that node's pending guesses and can throw on one that later drops. The stage then stops showing at once, the throw reaches the realm's `onError`, and the call answers that defect however the body ended, a success included.

## Answers

| Call | Answers |
| --- | --- |
| `{ optimistic: true }` | An option of `Frond.Journal.stage` ([Operations](operations.md)): the stage's writes show to every read while its section runs, over the visible stages opened before it in the realm. A refresh takes no such option. |

## See also

- [Operations](operations.md): admission, timeouts, and journal stages
- [Choosing the body](choosing.md): where an optimistic change belongs
