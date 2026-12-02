// The chat server: the procedures over a WebSocket at `/rpc`, and the control panel's knobs at
// `/control`. `serve` answers a layer that runs it on a port, for `main.ts` and for the tests.
import { BunHttpServer } from "@effect/platform-bun";
import { Effect, Layer, Ref, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { ChatRpcs } from "../src/protocol/chat";
import { Backend, type Knobs } from "./backend";

const Handlers = ChatRpcs.toLayer(
  Effect.gen(function* () {
    const backend = yield* Backend;
    const gated = <A, E, R>(procedure: string, effect: Effect.Effect<A, E, R>) =>
      Effect.andThen(backend.gate(procedure), effect);
    return ChatRpcs.of({
      SignIn: ({ name }) => gated("SignIn", backend.signIn(name)),
      Rooms: ({ token, filter }) =>
        gated("Rooms", Effect.andThen(backend.userOf(token), backend.rooms(filter))),
      OpenRoom: ({ token, roomId }) =>
        gated("OpenRoom", Effect.andThen(backend.userOf(token), backend.room(roomId))),
      Join: ({ token, roomId }) =>
        gated("Join", Effect.andThen(backend.userOf(token), backend.join(roomId))),
      Post: ({ token, roomId, text, replyTo }) =>
        gated(
          "Post",
          Effect.flatMap(backend.userOf(token), (author) =>
            backend.post(author, roomId, text, replyTo)
          )
        ),
      Follow: ({ token, roomId, after }) =>
        Stream.unwrap(Effect.as(backend.userOf(token), backend.follow(roomId, after))),
      People: ({ token }) => gated("People", Effect.andThen(backend.userOf(token), backend.people)),
      Profile: ({ token, userId }) =>
        gated("Profile", Effect.andThen(backend.userOf(token), backend.person(userId))),
    });
  })
);

const Control = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const backend = yield* Backend;
    yield* router.add(
      "GET",
      "/control",
      Effect.map(Ref.get(backend.knobs), HttpServerResponse.jsonUnsafe)
    );
    yield* router.add(
      "POST",
      "/control",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = (yield* request.json) as Partial<Knobs>;
        const knobs = yield* Ref.updateAndGet(backend.knobs, (current) => ({
          latencyMs: Math.max(0, Number(body.latencyMs ?? current.latencyMs)),
          failureRate: Math.min(1, Math.max(0, Number(body.failureRate ?? current.failureRate))),
        }));
        return HttpServerResponse.jsonUnsafe(knobs);
      })
    );
  })
);

const Routes = Layer.mergeAll(
  RpcServer.layerHttp({ group: ChatRpcs, path: "/rpc", protocol: "websocket" }).pipe(
    Layer.provide(Handlers),
    Layer.provide(RpcSerialization.layerJson)
  ),
  Control
);

/** The server on `port`, over the `Backend` it is provided. */
export const serve = (port: number) =>
  HttpRouter.serve(Routes, { disableLogger: true }).pipe(
    Layer.provide(BunHttpServer.layer({ port, hostname: "127.0.0.1" }))
  );
