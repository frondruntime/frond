// Runs a test against the real chat server on a free port and a runtime started the way
// `main.tsx` starts one, with the server's address and an in-memory name store provided.
import { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Context, Effect, Layer, Ref, type Scope } from "effect";
import { Backend, type Knobs } from "../server/backend";
import { serve } from "../server/server";
import { memoryNames, Names, ServerUrl } from "../src/app/services";

export interface Harness {
  readonly runtime: Frond.Runtime;
  readonly realm: Realm;
  readonly names: ReturnType<typeof memoryNames>;
  /** Changes how the server misbehaves from now on. */
  readonly setKnobs: (knobs: Partial<Knobs>) => Effect.Effect<void>;
}

let nextPort = 19_000 + Math.floor(Math.random() * 20_000);

/** Starts the server and a runtime in the current scope, signed in as `name` when one is given. */
export const startApp = (
  options: { readonly name?: string; readonly knobs?: Partial<Knobs> } = {}
): Effect.Effect<Harness, never, Scope.Scope> =>
  Effect.gen(function* () {
    nextPort += 1;
    const port = nextPort;
    const initial = { latencyMs: 0, failureRate: 0, ...options.knobs };
    const services = yield* Layer.build(
      serve(port).pipe(Layer.provideMerge(Backend.layer(initial)))
    ).pipe(Effect.orDie);
    const backend = Context.get(services, Backend);
    const names = memoryNames(options.name);
    const realm = Realm.make();
    const runtime = yield* Effect.acquireRelease(
      Frond.Runtime.start({ realm, closeTimeout: "5 seconds" }).pipe(
        Effect.provideService(ServerUrl, `ws://127.0.0.1:${port}/rpc`),
        Effect.provideService(Names, names)
      ),
      (started) => started.stop
    );
    return {
      runtime,
      realm,
      names,
      setKnobs: (knobs) => Ref.update(backend.knobs, (current) => ({ ...current, ...knobs })),
    };
  });
