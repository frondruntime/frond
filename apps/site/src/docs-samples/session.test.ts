// Backs `Session` and `Names` in docs/public/nodes/dependencies.md and the services rule in
// docs/public/nodes/nodes.md.
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { memoryNames, Names, Session } from "./session";

test("with no store provided, the session's read is a defect naming the service", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  const failed = await Effect.runPromise(Effect.flip(runtime.handle(Session).read));
  expect(failed._tag).toBe("Defect");
  expect(String(failed._tag === "Defect" ? failed.defect : "")).toContain(
    "app/Names is not provided"
  );
  await Effect.runPromise(runtime.stop);
});

test("with a store provided around start, the session fails SignedOut, then signs in", async () => {
  const names = memoryNames();
  const runtime = await Effect.runPromise(
    Testing.start().pipe(Effect.provideService(Names, names))
  );
  const session = runtime.handle(Session);
  const signedOut = await Effect.runPromise(Effect.flip(session.read));
  expect(signedOut).toMatchObject({ _tag: "Failed", failure: { _tag: "SignedOut" } });

  names.save("ada");
  await Effect.runPromise(session.retry);
  const signedIn = await Effect.runPromise(session.read);
  expect(signedIn.result.token).toBeDefined();
  await Effect.runPromise(runtime.stop);
});
