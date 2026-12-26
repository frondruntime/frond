// The outcome a hook threw for, so an error boundary's fallback can show why a node failed from
// the one value it is handed, without knowing the error class `Frond.Outcome.getOrThrow` throws.
import type { Frond } from "@frondruntime/core";

/** What a hook throws for: a failure the node declared, what it died of, or an interruption. */
type Thrown = Exclude<Frond.Outcome<never, unknown>, { readonly _tag: "Success" }>;

const tags: ReadonlySet<unknown> = new Set(["Failure", "Defect", "Interrupted"]);

/**
 * The outcome carried by what a hook, `Preload`, or `Frond.Outcome.getOrThrow` threw: `Failure`
 * with the error the node declared, `Defect` with what it died of, or `Interrupted` with the
 * reason, such as `Stopped`. `undefined` for any other value. Never throws.
 */
export const failureOf = (thrown: unknown): Thrown | undefined => {
  try {
    // The class is core's own and not exported, so its name tells it from an app's error that
    // happens to carry an `outcome` field.
    if (!(thrown instanceof Error) || thrown.name !== "FrondError" || !("outcome" in thrown)) {
      return undefined;
    }
    const outcome: unknown = thrown.outcome;
    return typeof outcome === "object" && outcome !== null && tags.has((outcome as Thrown)._tag)
      ? (outcome as Thrown)
      : undefined;
  } catch {
    return undefined;
  }
};
