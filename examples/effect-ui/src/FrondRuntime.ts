// The wiring: one Frond runtime per host, started and stopped by a Layer the entry module provides.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Context, Effect, Layer } from "effect";
import { Journal } from "./Counter.ts";

export class FrondRuntime extends Context.Service<
  FrondRuntime,
  {
    readonly runtime: Frond.Runtime;
    /** Each incarnation's start and end, as the counters wrote them. */
    readonly $journal: Box<ReadonlyArray<string>>;
  }
>()("example/FrondRuntime") {
  /**
   * Starts the runtime when the Layer is built and stops it, closing every node, when the Layer's
   * scope closes. The realm is disposed after the stop, since its scope was opened first.
   */
  static readonly layer = Layer.effect(
    FrondRuntime,
    Effect.gen(function* () {
      const realm = yield* Realm.scoped();
      const $journal = Box.make(realm, [] as ReadonlyArray<string>);
      const journal = (line: string) =>
        Realm.update(realm, (read, write) => {
          write($journal, [...read($journal), line]);
        });
      const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" }).pipe(
        Effect.provideService(Journal, journal)
      );
      yield* Effect.addFinalizer(() => runtime.stop);
      return { runtime, $journal };
    })
  );
}
