// Printed by docs/public/failures/lifetime.md.
import { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Transport } from "./cleanup";

// #region host
export interface App {
  readonly runtime: Frond.Runtime;
  readonly realm: Realm;
}

// Stops the runtime, then disposes its realm: once `stop` answers, Frond writes nothing more there.
export const shutdown = (app: App) =>
  app.runtime.stop.pipe(Effect.andThen(Effect.sync(() => Realm.dispose(app.realm))));

// Starts a runtime on the realm and reads what the first screen needs. A failed read shuts both
// down, so the next attempt starts from a fresh realm and nothing of this one stays open.
export const start = (realm: Realm) =>
  Effect.gen(function* () {
    const runtime = yield* Frond.Runtime.start({ realm, closeTimeout: "5 seconds" });
    yield* runtime.handle(Transport).read.pipe(Effect.onError(() => shutdown({ runtime, realm })));
    return { runtime, realm } satisfies App;
  });

export const boot = Effect.suspend(() => start(Realm.make()));

// A hot reload starts the next app and waits until the tree has committed it, then shuts the old
// one down, so the mounted tree never reads a runtime that is stopping. With React, `render` calls
// `root.render` inside `flushSync`, which returns once the tree has committed. A failed handoff shuts the next app down and keeps the old.
export const reload = (current: App, render: (app: App) => Promise<void>) =>
  Effect.gen(function* () {
    const next = yield* boot;
    yield* Effect.tryPromise(() => render(next)).pipe(Effect.onError(() => shutdown(next)));
    yield* shutdown(current);
    return next;
  });
// #endregion
