// A renderer's conformance report: per clause, holds, breaks, or not offered, with the scenarios
// that ran and what an app on that renderer would see. On the reference renderer a break is
// Frond's to fix; on any other renderer a clause that holds on the reference and breaks there is
// that renderer breaking it.
import { type ClauseId, contract } from "./contract";
import { type Host, invariants, type ScenarioResult } from "./kit";

export type Verdict = "holds" | "breaks" | "not offered" | "not tested";

export interface ClauseVerdict {
  readonly clause: ClauseId;
  readonly verdict: Verdict;
  readonly ran: ReadonlyArray<string>;
  readonly red: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<string>;
}

export interface ConformanceReport {
  readonly host: string;
  readonly renderer: string;
  readonly reference: boolean;
  readonly clauses: ReadonlyArray<ClauseVerdict>;
  readonly results: ReadonlyArray<ScenarioResult>;
}

export const reportOf = (
  host: Host,
  results: ReadonlyArray<ScenarioResult>,
  reference: boolean
): ConformanceReport => ({
  host: host.name,
  renderer: host.renderer,
  reference,
  results,
  clauses: contract.map(({ id }) => {
    const mine = results.filter((result) => result.clauses.includes(id));
    const ran = mine.filter((result) => result.status !== "skipped").map((result) => result.id);
    const red = mine.filter((result) => result.status === "breaks").map((result) => result.id);
    const skipped = mine.filter((result) => result.status === "skipped").map((result) => result.id);
    const verdict: Verdict =
      mine.length === 0
        ? "not tested"
        : red.length > 0
          ? "breaks"
          : ran.length === 0
            ? "not offered"
            : "holds";
    return { clause: id, verdict, ran, red, skipped };
  }),
});

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

/** The report as Markdown, for a person or for the other team. */
export const markdownOf = (report: ConformanceReport): string => {
  const lines: Array<string> = [];
  lines.push(`# Frond renderer conformance: ${report.host}`, "");
  lines.push(`Renderer: ${report.renderer}.`, "");
  lines.push(
    report.reference
      ? "This is a reference renderer: a clause that breaks here is a Frond bug or a clause that asks more than React gives, never the renderer's fault."
      : "A clause that holds on the reference renderer and breaks here is this renderer breaking it.",
    ""
  );
  lines.push("| Clause | Verdict | Scenarios | Red | What an app sees when it breaks |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const verdict of report.clauses) {
    const clause = contract.find((entry) => entry.id === verdict.clause);
    lines.push(
      `| ${verdict.clause} | ${verdict.verdict} | ${verdict.ran.join(", ") || "none"}${
        verdict.skipped.length > 0 ? ` (skipped: ${verdict.skipped.join(", ")})` : ""
      } | ${verdict.red.join(", ") || "none"} | ${cell(clause?.symptom ?? "")} |`
    );
  }
  lines.push("", "## Scenarios", "");
  lines.push("| Scenario | Clauses | Result | Commits | Commit checks run / skipped |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const result of report.results) {
    const status =
      result.status === "skipped" ? `skipped: needs ${result.missing.join(", ")}` : result.status;
    lines.push(
      `| ${result.id}: ${cell(result.title)} | ${result.clauses.join(", ")} | ${status} | ${
        result.stats.commits
      } | ${result.stats.commitChecks} / ${result.stats.commitChecksSkipped} |`
    );
  }
  const red = report.results.filter((result) => result.status === "breaks");
  if (red.length > 0) {
    lines.push("", "## Red scenarios", "");
    for (const result of red) {
      lines.push(`### ${result.id}: ${result.title}`, "");
      for (const failure of result.failures) {
        lines.push(`- ${failure.check}: ${cell(failure.message)}`);
      }
      lines.push("");
    }
  }
  lines.push("", "## Checks run after every scenario", "");
  for (const invariant of invariants) {
    lines.push(`- ${invariant.id}: ${invariant.states}`);
  }
  lines.push("");
  return lines.join("\n");
};
