// One Frond node, written as any Frond app writes it: nothing here knows Effect UI renders it.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus-effect";
import { Context, Effect } from "effect";

/**
 * Where a counter writes the start and end of each incarnation, so the page can show that an evict
 * closes the incarnation's scope. The host provides it around `Frond.Runtime.start`; a body that
 * runs without it fails with a message naming what is missing.
 */
export const Journal = Context.Reference<(line: string) => void>("example/Journal", {
  defaultValue: () => {
    throw new Error("example/Journal is not provided: provide it around Frond.Runtime.start");
  },
});

export class Counter extends Frond.Node(
  {
    name: "Counter",
    key: Frond.Key.structure<{ readonly counterId: string }>(),
    result: Frond.Result.type<{ readonly $count: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const journal = yield* Journal;
        // Stands in for a load, so the page shows the counter loading.
        yield* Effect.sleep("20 millis");
        journal(`acquired ${context.key.counterId}`);
        // Runs when the incarnation's scope closes: on an evict, or when the runtime stops.
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => journal(`closed ${context.key.counterId}`))
        );
        return { $count: Box.make(context.realm, 0) };
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      increment: Frond.Operation(
        function* (context) {
          let next = 0;
          context.update((read, write) => {
            next = read(context.result.$count) + 1;
            write(context.result.$count, next);
          });
          return next;
        },
        { admission: "queue", timeout: "5 seconds" }
      ),
    },
  }
) {}
