/// <reference types="bun" />
// Backs docs/public/failures/failures.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { Outbox } from "./failures";
import { Profile } from "./nodes";

test("a failed Profile answers its failure until a retry starts a new attempt", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const original = globalThis.fetch;
  let online = false;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (!online) {
      throw new Error("offline");
    }
    return Response.json({ id: "ada", name: "Ada" });
  }) as unknown as typeof fetch;

  try {
    const profile = runtime.handle(Profile, { userId: "ada" });

    const first = await Frond.runEffect(profile.read);
    expect(first).toMatchObject({ _tag: "Failure", error: { _tag: "ProfileUnavailable" } });
    expect(calls).toBe(3);

    online = true;
    expect(await Frond.runEffect(profile.read)).toEqual(first);
    expect(calls).toBe(3);

    await Effect.runPromise(profile.retry);
    const retried = Frond.Outcome.getOrThrow(await Frond.runEffect(profile.read));
    expect(retried.result).toEqual({ id: "ada", name: "Ada" });
    expect(calls).toBe(4);

    await Effect.runPromise(profile.retry);
    expect(Frond.Outcome.getOrThrow(await Frond.runEffect(profile.read))).toBe(retried);
  } finally {
    globalThis.fetch = original;
  }
});

test("a call answers the failure its failures map classifies", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const outcome = await Frond.runEffect(
    runtime.handle(Outbox, { roomId: "general" }).operations.send()
  );
  expect(outcome).toMatchObject({ _tag: "Failure", error: { _tag: "Undelivered" } });
  expect(Frond.Report.from(outcome)).toMatchObject({
    code: "Undelivered",
    recovery: "retry",
    report: "expected",
  });
});

test("Frond.timeout fails a step with TimedOut and Outcome.all keeps the first failure", async () => {
  const failure = await Effect.runPromise(Effect.flip(Frond.timeout(Effect.never, "10 millis")));
  expect(failure).toBeInstanceOf(Frond.TimedOut);
  expect(failure.timeout).toEqual(expect.anything());

  const success = { _tag: "Success", value: 1 } as const;
  const failed = { _tag: "Failure", error: "no" } as const;
  expect(Frond.Outcome.all([success, failed])).toBe(failed);
  expect(Frond.Outcome.all({ a: success })).toEqual({ _tag: "Success", value: { a: 1 } });
  expect(() => Frond.Outcome.getOrThrow(failed)).toThrow("Failed");
});
