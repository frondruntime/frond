/// <reference types="bun" />
// Backs observability.ts, printed by docs/public/tools/observability.md.
import { expect, spyOn, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { explainProfile, startObserved, type Tracker } from "./observability";

test("a failed read reaches the reporter, scrubbed, and shows in the inspection", async () => {
  const captured: Array<{ readonly error: Error; readonly tags: Record<string, string> }> = [];
  const tracker: Tracker = {
    capture: (error, tags) => void captured.push({ error, tags: { ...tags } }),
  };
  // Bun's `fetch` carries `preconnect`, so the stub keeps the real one.
  const offline = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => Promise.reject(new Error("offline /users/ada")), {
      preconnect: globalThis.fetch.preconnect,
    })
  );
  try {
    await using testRuntime = await Effect.runPromise(Testing.start());
    const runtime = await Effect.runPromise(startObserved(testRuntime.realm, tracker));
    const explained = await explainProfile(runtime, "ada");
    await Bun.sleep(20);

    expect(explained.runtime).toBe(runtime.id);
    expect(explained.reportId?.startsWith(`${runtime.id}:`)).toBe(true);
    expect(explained.state).toBe("Failed");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.tags["frond.runtime.id"]).toBe(runtime.id);
    expect(captured[0]?.tags["frond.node"]).toBe("Profile");
    expect(captured[0]?.error.message).toContain("ProfileUnavailable");
    expect(captured[0]?.error.message).not.toContain("ada");
    await Effect.runPromise(runtime.stop);
  } finally {
    offline.mockRestore();
  }
});
