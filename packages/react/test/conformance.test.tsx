// The renderer conformance set on T0: React DOM on happy-dom, driven by React's `act`. React is
// the reference renderer, so every scenario must hold here; one that breaks is a Frond bug or a
// clause that asks more than React gives. Run with `FROND_CONFORMANCE_REPORT=<path>` to write the
// report as Markdown.
import { afterAll, describe, expect, test } from "bun:test";
import { domHost } from "./conformance/domHost";
import { runScenario, type ScenarioResult } from "./conformance/kit";
import { markdownOf, reportOf } from "./conformance/report";
import { scenarios } from "./conformance/scenarios/index";

const host = domHost({ name: "T0 react-dom on happy-dom", dom: "happy-dom", drive: "act" });

/**
 * Scenarios red on React that are Frond bugs found by this set and not fixed yet, each with the
 * checks it fails. The test asserts the scenario still breaks in exactly that way, so the fix
 * turns it red here and its entry goes.
 */
const knownRed: Readonly<
  Record<string, { readonly checks: ReadonlyArray<string>; readonly why: string }>
> = {};

const results: Array<ScenarioResult> = [];

describe(`renderer conformance on ${host.name}`, () => {
  for (const scenario of scenarios) {
    const offered = (scenario.needs ?? []).every((need) => host.offers.has(need));
    const red = knownRed[scenario.id];
    const name = `${scenario.id} (${scenario.clauses.join(", ")}): ${scenario.title}`;
    // A scenario needing what this host does not offer runs on a host that does.
    if (!offered) {
      test.skip(name, () => undefined);
      results.push({
        id: scenario.id,
        clauses: scenario.clauses,
        title: scenario.title,
        status: "skipped",
        missing: (scenario.needs ?? []).filter((need) => !host.offers.has(need)),
        failures: [],
        stats: { commits: 0, renders: 0, events: 0, commitChecks: 0, commitChecksSkipped: 0 },
      });
      continue;
    }
    test(red === undefined ? name : `${name} [known Frond bug]`, async () => {
      const result = await runScenario(host, scenario);
      results.push(result);
      if (red === undefined) {
        expect(result.failures).toEqual([]);
        expect(result.status).toBe("holds");
      } else {
        expect([...new Set(result.failures.map((failure) => failure.check))]).toEqual([
          ...red.checks,
        ]);
      }
    });
  }
});

afterAll(async () => {
  const path = process.env["FROND_CONFORMANCE_REPORT"];
  if (path !== undefined && path !== "") {
    await Bun.write(path, markdownOf(reportOf(host, results, true)));
  }
});
