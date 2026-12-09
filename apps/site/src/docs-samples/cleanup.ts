// Printed by docs/public/failures/lifetime.md and docs/public/nodes/dependencies.md.
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";
import { Session } from "./session";

// #region transport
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

// #endregion

export { OpenSocket, type Socket, Transport };
