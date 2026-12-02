import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Session, SignIn, SignOut } from "../src/app/session";
import { startApp } from "./harness";

test("a person with no name kept is signed out until they sign in", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { runtime, names } = yield* startApp();
        const failed = yield* Effect.flip(runtime.handle(Session).read);
        expect(failed).toMatchObject({ _tag: "Failed", failure: { _tag: "SignedOut" } });

        yield* runtime.workflow(SignIn, "ada");
        const session = yield* runtime.handle(Session).read;
        expect(session.result.userId).toBe("ada");

        yield* runtime.workflow(SignOut);
        expect(names.load()).toBeUndefined();
      })
    )
  ));
