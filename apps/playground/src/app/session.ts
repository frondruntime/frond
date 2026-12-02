// Who is signed in. The session signs in with the name the person last used, and fails `SignedOut`
// when there is none, which the app shows as the sign-in form. `Transport` reads the session, so
// the socket every other node uses belongs to one session and closes with it.
import { Frond } from "@frondruntime/core";
import { Data, Effect } from "effect";
import { Names } from "./services";
import { connect } from "./transport";

/** No name is kept, so nobody is signed in. */
export class SignedOut extends Data.TaggedError("SignedOut") {}

export class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ userId: string; token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const names = yield* Names;
        const name = names.load();
        // A blank name is no name: the server would refuse it, so show the form again.
        if (name === undefined || name.trim() === "") {
          return yield* new SignedOut();
        }
        // No session yet, so no transport: the sign-in opens a connection of its own, closed once
        // the server answers.
        const { userId, token } = yield* Effect.scoped(
          Effect.flatMap(connect, (client) => client.SignIn({ name }))
        );
        return { userId, token: Frond.Sensitive.seal(token) };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

/** The token to send with a request, from a session view. */
export const tokenOf = (session: Frond.ViewOf<typeof Session>) =>
  Frond.Sensitive.unseal(session.result.token);

/**
 * Keeps `name` and signs in with it: retries the session, which fails `SignedOut` until a name is
 * kept. A workflow, so it runs in the runtime's context and never beside a sign-out.
 */
export const SignIn = Frond.Workflow.define({
  name: "SignIn",
  program: (runtime, name: string) =>
    Effect.gen(function* () {
      (yield* Names).save(name.trim());
      yield* runtime.handle(Session).retry;
    }),
  // A refused sign-in shows as the session's failure, with a way to use another name.
  recover: () => Effect.void,
});

/** Forgets the name and ends the session, and with it the socket and every node that read it. */
export const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: (runtime) =>
    Effect.gen(function* () {
      (yield* Names).clear();
      yield* runtime.handle(Session).evict;
    }),
  // The name is gone either way; end the session even when the evict did not land.
  recover: (_cause, runtime) => runtime.handle(Session).evict,
});
