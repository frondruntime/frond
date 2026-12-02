// Every conformance scenario, in the order of the clauses they prove.
import type { Scenario } from "../kit";
import { concurrentScenarios } from "./concurrent";
import { failureScenarios } from "./failures";
import { readScenarios } from "./reads";
import { storeScenarios } from "./stores";

export const scenarios: ReadonlyArray<Scenario> = [
  ...readScenarios,
  ...storeScenarios,
  ...failureScenarios,
  ...concurrentScenarios,
];
