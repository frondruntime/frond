// The app's one way to the server: an Effect RPC client over a WebSocket. Every other node reaches
// the server through this node's result, so it is the only code that knows how the app talks to it.
// The socket belongs to the signed-in session: it opens once `Session` is Ready and closes with it,
// so a sign-out closes the socket and every node that reads it.
import { Frond } from "@frondruntime/core";
import { Effect, Layer, type Scope } from "effect";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { ChatRpcs } from "../protocol/chat";
import { ServerUrl } from "./services";
import { Session } from "./session";

/** The typed client of the chat server's procedures. */
export type ChatClient = RpcClient.FromGroup<typeof ChatRpcs, RpcClientError.RpcClientError>;

/** Opens a client to the server in the current scope; closing the scope closes its socket. */
export const connect: Effect.Effect<ChatClient, never, Scope.Scope> = Effect.gen(function* () {
  const url = yield* ServerUrl;
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
      Layer.provide(Socket.layerWebSocket(url)),
      Layer.provide(Socket.layerWebSocketConstructorGlobal),
      Layer.provide(RpcSerialization.layerJson)
    )
  );
  return yield* RpcClient.make(ChatRpcs).pipe(Effect.provideContext(protocol));
});

export class Transport extends Frond.Node(
  {
    name: "Transport",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<ChatClient>(),
    dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        // Built into the acquire's scope, so the socket stays open while the node is Ready and
        // closes with it.
        return yield* connect;
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
