# Lifetime and cleanup

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/failures/lifetime.md.

Sections: Example, Rules, Answers, See also.

## Example

`Transport` is the chat app's socket. It declares `Session` ([Dependencies](https://frondruntime.dev/docs/nodes/dependencies)), and its acquire opens the socket with the session's token and registers the close with `Effect.acquireRelease`.

```ts
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";
import { Session } from "./session";

interface Socket {
  readonly rooms: () => ReadonlyArray<string>;
  readonly close: () => void;
}

// How the app opens a socket. The host and each test provide it; the default names what is missing.
const OpenSocket = Context.Reference<(token: string) => Socket>("app/OpenSocket", {
  defaultValue: () => {
    throw new Error("app/OpenSocket is not provided: provide it around Frond.Runtime.start");
  },
});

class Transport extends Frond.Node(
  {
    name: "Transport",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<Socket>(),
    dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const open = yield* OpenSocket;
        const token = Frond.Sensitive.unseal(context.dependencies.session.result.token);
        return yield* Effect.acquireRelease(
          Effect.sync(() => open(token)),
          (socket) => Effect.sync(() => socket.close())
        );
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

The test reads `Transport`, stops the runtime, and checks that the socket closed.

```ts
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { OpenSocket, Transport } from "./cleanup";
import { memoryNames, Names } from "./session";

test("stop waits for the socket the acquire opened to close", () => {
  const lifetime: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const testRuntime = yield* Testing.start();
      try {
        const runtime = yield* Frond.Runtime.start({
          realm: testRuntime.realm,
          closeTimeout: "5 seconds",
        });

        yield* runtime.handle(Transport).read;
        expect(lifetime).toEqual(["opened with token-ada"]);
        yield* runtime.stop;
        expect(lifetime).toEqual(["opened with token-ada", "closed"]);
      } finally {
        yield* testRuntime.stop;
      }
    }).pipe(
      Effect.provideService(OpenSocket, (token) => {
        lifetime.push(`opened with ${token}`);
        return { rooms: () => [], close: () => void lifetime.push("closed") };
      }),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
});
```

## Rules

- A resource an acquire adds to its scope closes when its incarnation ends, by an evict or
  `runtime.stop`. Build a client's layer there with `Layer.build`, because `Effect.provide(layer)`
  closes it as the acquire returns.
- Live work runs in a scope of its own, which closes before the acquire's scope, so live work never
  outlives what the acquire opened.
- An operation or refresh body has a scope that closes as the body ends, before the caller is
  answered. A resource that must outlast a call belongs in the acquire.
- A close past its `closeTimeout`, the runtime's or the acquire's own, reports a defect with
  `TimedOut` and counts as closed while its cleanup runs on unawaited. Give a node with a slow
  finalizer its own `closeTimeout`.
- Once `runtime.stop` begins, a read, call, or refresh through a handle answers `Interrupted` with
  `Stopped`. Once `runtime.stop` answers, Frond writes nothing more to the realm, so the host may dispose the
  realm then.

## Answers

| Call | Answers |
| --- | --- |
| `Frond.Runtime.start(options)` | An Effect answering a `Frond.Runtime`. `options.realm` and `options.closeTimeout`, a duration or `"unbounded"`, are required; `sinks`, `reporters` and `replace` are optional. `replace` lists the classes whose fakes run in their place for the life of the runtime, as for a demo or offline mode, each at most once: `Frond.Runtime.replace(Original, Fake)` makes one entry, and [Testing](https://frondruntime.dev/docs/tools/testing) says what a fake must match. A fake takes no dependencies and stands in for everything under the original, so replacing `Transport` here makes no `Session`. Handles, dependents and `DependencyFailed` keep naming the original, and a class replaced twice makes the start die with a `TypeError`. Node work runs in the context it started in: a `Context.Reference` provided on this Effect reaches every body and every workflow, one provided on a read, on `stop`, or in host code outside the runtime does not, and an unprovided one reads its default. A reference's default is built once and shared by every runtime in the process, so it holds no state of its own, or throws; state that belongs to one runtime goes in a node, or is provided around `Frond.Runtime.start`. |
| `runtime.stop` | An Effect that ends every node and answers once every close has ended or run past its limit. Every caller waits on one shutdown, which a leaving caller does not cancel. |
| `runtime[Symbol.asyncDispose]` | Runs `stop` as a promise, so `await using runtime = await Effect.runPromise(Frond.Runtime.start(options))` stops the runtime when the scope ends. The realm stays the host's to dispose. |

## See also

- [Nodes and handles](https://frondruntime.dev/docs/nodes/nodes): evict and the next read
- [Live work and channels](https://frondruntime.dev/docs/work/live): when a live body starts and stops
