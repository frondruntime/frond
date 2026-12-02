/// <reference types="bun" />
// Each demo on the site replays a fixture from `fixtures/`. This test runs the samples' own
// classes on a test runtime and compares what it emitted with each fixture, so a demo cannot show
// an event, an order, or a report the runtime does not produce. After a change to a sample or to
// the runtime, `SITE_FIXTURES=write bun --conditions=source test <this file>` writes them again.
import { expect, test } from "bun:test";
import {
  admissionRuns,
  chatRun,
  cycleRun,
  derivedRun,
  lateResultRun,
  signOutRun,
  tickerRun,
} from "./demoRuns";

const runs: Readonly<Record<string, () => Promise<unknown>>> = {
  signOut: signOutRun,
  ticker: tickerRun,
  admissions: admissionRuns,
  chat: chatRun,
  cycle: cycleRun,
  lateResult: lateResultRun,
  derived: derivedRun,
};

for (const [name, run] of Object.entries(runs)) {
  test(`the ${name} fixture is what a test runtime emits`, async () => {
    const path = `${import.meta.dir}/fixtures/${name}.json`;
    const text = `${JSON.stringify(await run(), null, 2)}\n`;
    if (Bun.env["SITE_FIXTURES"] === "write") {
      await Bun.write(path, text);
    }
    expect(JSON.parse(text)).toEqual(await Bun.file(path).json());
  });
}
