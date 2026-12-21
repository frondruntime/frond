# Optimistic operations

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/work/optimistic.md.

## Example

`Likes` holds a message's like count. Its `like` operation is declared `optimistic: true`: the
count goes up as the body writes its guess, and the server's count replaces it when the call
lands. The operation opens a visible Sorus stage
([Stages](https://sorus.frondruntime.dev/docs/state/stages)) in place of the hidden one.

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
          // The guess, written before the request: every reader sees it at once.
          context.update((read, write) =>
            write(context.result.$count, read(context.result.$count) + 1)
          );
          const count = yield* (yield* SendLike)(context.key.messageId);
          // The server's count replaces the guess as the call lands.
          context.update((_read, write) => write(context.result.$count, count));
        },
        { admission: "queue", timeout: "5 seconds", optimistic: true }
      ),
    },
  }
) {}
```

## Rules

- Write the guess with `context.update` before the first request, because it shows only from that write, and a call waiting for the lane shows nothing until its body runs.
- Write the server's answer in a second `context.update`, because the call's writes land together and the answer then replaces the guess.
- Show a refused change from the call's outcome, because a guess that does not land, one whose last caller left included, is taken back with no event.
- Omit `optimistic` on an operation whose recipe guards on another node's value, because an optimistic recipe reads that node's pending guesses and can throw on one that later drops.

## Answers

| Call | Answers |
| --- | --- |
| `optimistic: true` | An option of `Frond.Operation` ([Operations](operations.md)): the body's `context.update` writes show to every read while it runs, over the visible stages opened before it in the realm. A refresh takes no such option. |

## See also

- [Operations](operations.md): admission, timeouts, and `context.update`
- [Choosing the body](choosing.md): where an optimistic change belongs
