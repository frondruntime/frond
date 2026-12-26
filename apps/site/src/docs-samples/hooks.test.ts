// Backs the `boundary` region of hooks.tsx, printed by docs/public/react/react.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { failureOf } from "@frondruntime/react";
import { Effect } from "effect";
import { messageOf, reportable } from "./hooks";
import { Profile } from "./nodes";

const thrownBy = (outcome: Frond.Outcome<unknown, unknown>): unknown => {
  try {
    Frond.Outcome.getOrThrow(outcome);
  } catch (error) {
    return error;
  }
  throw new Error("the outcome did not throw");
};

test("a node's failure reads its declared error, and the boundary leaves its report to Frond", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const thrown = thrownBy(await Frond.runEffect(runtime.handle(Profile, { userId: "ada" }).read));

  expect(messageOf(thrown)).toBe("The profile is unavailable right now");
  expect(reportable(thrown)).toBe(false);
  expect(Frond.Report.from(thrown)?.code).toBe("ProfileUnavailable");
});

test("an error Frond did not throw is the boundary's to report", () => {
  const bug = new Error("render bug");
  expect(reportable(bug)).toBe(true);
  expect(messageOf(bug)).toBe("Something went wrong");
});

test("a read the runtime's stop ended says the app is closing", async () => {
  const runtime = await Effect.runPromise(Testing.start());
  await Effect.runPromise(runtime.stop);
  const thrown = thrownBy(await Frond.runEffect(runtime.handle(Profile, { userId: "ada" }).read));

  expect(failureOf(thrown)).toMatchObject({ _tag: "Interrupted", reason: "Stopped" });
  expect(messageOf(thrown)).toBe("The app is closing");
  expect(reportable(thrown)).toBe(false);
});
