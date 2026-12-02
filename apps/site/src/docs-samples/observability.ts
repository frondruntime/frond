// Printed in docs/public/tools/observability.md.
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";
import { Profile } from "./nodes";

// #region observe
export interface Tracker {
  readonly capture: (error: Error, tags: Readonly<Record<string, string>>) => void;
}

const scrub: Frond.Scrub = (text) => text.replaceAll(/\/users\/\w+/g, "/users/[id]");

export function startObserved(realm: Frond.RuntimeOptions["realm"], tracker: Tracker) {
  const sink: Frond.Sink = {
    name: "work-trace",
    receive: (event) => Effect.sync(() => console.info(event.seq, event._tag)),
  };
  const reporter: Frond.Reporter = {
    name: "tracker",
    receive: (report) =>
      Effect.sync(() =>
        tracker.capture(
          Frond.Report.toError(report, { scrub }),
          Frond.Report.tags(report, { scrub })
        )
      ),
  };
  return Frond.Runtime.start({
    realm,
    sinks: [sink],
    reporters: [reporter],
    closeTimeout: "5 seconds",
  });
}
// #endregion

// #region inspect
export async function explainProfile(runtime: Frond.Runtime, userId: string) {
  const outcome = await Frond.runEffect(runtime.handle(Profile, { userId }).read);
  const report = Frond.Report.from(outcome);
  const entry = runtime.inspect().find((inspected) => inspected.node === "Profile");
  return { runtime: runtime.id, reportId: report?.id, state: entry?.state };
}
// #endregion
