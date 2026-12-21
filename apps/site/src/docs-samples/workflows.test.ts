/// <reference types="bun" />
// Backs the sign-out and sign-in workflows in docs/public/work/workflows.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { memoryNames, Names, Session } from "./session";
import { signIn, signOut } from "./workflows";

const startWith = (names = memoryNames("ada")) =>
  Effect.runPromise(Testing.start().pipe(Effect.provideService(Names, names)));

const sessionEnded = (runtime: Awaited<ReturnType<typeof startWith>>) =>
  Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "IncarnationEnded" && event.node === "Session")
  );

test("a sign-out clears the kept name, then evicts the session", async () => {
  const names = memoryNames("ada");
  await using runtime = await startWith(names);
  await Effect.runPromise(runtime.handle(Session).read);

  expect(await signOut(runtime)).toMatchObject({ _tag: "Success", value: undefined });
  await sessionEnded(runtime);
  const ended = await Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "WorkflowEnded")
  );
  expect(ended).toMatchObject({ end: "Success", recover: "NotRun" });
  expect(names.load()).toBeUndefined();
});

test("a sign-out that dies before its evict recovers by evicting the session", async () => {
  const names = {
    ...memoryNames("ada"),
    clear: () => {
      throw new Error("storage unavailable");
    },
  };
  await using runtime = await startWith(names);
  await Effect.runPromise(runtime.handle(Session).read);

  expect(await signOut(runtime)).toMatchObject({ _tag: "Defect" });
  await sessionEnded(runtime);
  const ended = await Effect.runPromise(
    runtime.awaitEvent((event) => event._tag === "WorkflowEnded")
  );
  expect(ended).toMatchObject({ end: "Defect", recover: "Success" });
});

test("signing in keeps the name and retries the session, which then reads the account", async () => {
  const names = memoryNames();
  await using runtime = await startWith(names);
  const signedOut = await Effect.runPromise(Effect.flip(runtime.handle(Session).read));
  expect(signedOut).toMatchObject({ _tag: "Failed", failure: { _tag: "SignedOut" } });

  expect(await signIn(runtime, "ada")).toMatchObject({ _tag: "Success" });
  expect(names.load()).toBe("ada");
  await Effect.runPromise(runtime.handle(Session).read);

  expect(await signOut(runtime)).toMatchObject({ _tag: "Success" });
  expect(names.load()).toBeUndefined();
});

test("a step bounded with Frond.timeout fails the run as Failed with TimedOut", async () => {
  const Slow = Frond.Workflow.define({
    name: "Slow",
    program: () =>
      Frond.timeout(Effect.never, "10 millis").pipe(
        // A program fails only with a ReadError, so its own failure is written as `Failed`.
        Effect.catchTag("TimedOut", (failure) =>
          Effect.fail<Frond.ReadError<Frond.TimedOut>>({ _tag: "Failed", failure })
        )
      ),
    recover: () => Effect.void,
  });
  await using runtime = await startWith();

  const outcome = await Frond.runEffect(runtime.workflow(Slow));
  expect(outcome).toMatchObject({ _tag: "Failure", error: { _tag: "TimedOut" } });
});
