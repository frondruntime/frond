/// <reference types="bun" />
// Backs the report export in errors.ts.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Effect } from "effect";
import { exportReport } from "./errors";
import { Outbox } from "./failures";

test("export keeps the report's code in the error and the tags", async () => {
  await using runtime = await Effect.runPromise(Testing.start());
  const outcome = await Frond.runEffect(
    runtime.handle(Outbox, { roomId: "general" }).operations.send()
  );
  const report = Frond.Report.from(outcome);
  if (report === undefined) {
    throw new Error("The send failure has no report");
  }

  expect(report.cause[0]?.fields).toEqual({ roomId: "general" });
  expect(Frond.Report.from(Frond.Outcome.all([outcome]))).toBe(report);
  const exported = exportReport(report);
  expect(exported.error.message).toContain("Undelivered");
  expect(exported.tags["frond.code"]).toBe("Undelivered");
});
