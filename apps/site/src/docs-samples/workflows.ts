// Printed by docs/public/work/workflows.md and docs/public/failures/failures.md.
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Names, Session } from "./session";

// #region signOut
const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: (runtime) =>
    Effect.gen(function* () {
      (yield* Names).clear();
      yield* runtime.handle(Session).evict;
    }),
  // The name is gone either way; end the session even when the evict did not land.
  recover: (_cause, runtime) => runtime.handle(Session).evict,
});
// #endregion

// #region signIn
// The name is the run's input: two sign-ins with the same name share one run.
const SignIn = Frond.Workflow.define({
  name: "SignIn",
  program: (runtime, name: string) =>
    Effect.gen(function* () {
      (yield* Names).save(name.trim());
      yield* runtime.handle(Session).retry;
    }),
  // A refused sign-in stays on the session as its failure, so nothing is put right.
  recover: () => Effect.void,
});

const signIn = (runtime: Frond.Runtime, name: string) =>
  Frond.runEffect(runtime.workflow(SignIn, name));
// #endregion

const signOut = (runtime: Frond.Runtime) => Frond.runEffect(runtime.workflow(SignOut));

export { SignIn, SignOut, signIn, signOut };
