// The one place the runtime names Sorus's stage API. A refresh body writes with `ctx.update` into a
// stage the runtime holds for that call, so nothing it writes shows until the call lands: the stage
// lands inside the job's update that settles the call, and a call that fails, times out, is
// interrupted, or is superseded drops it, leaving every box as it was. The stage is opened at the
// body's first `ctx.update`, so a body that writes none holds none. An operation body's journal
// opens, lands and drops its own stages through the same functions (`journal.ts`).
//
// Sorus's stage API changes again with its core rewrite, so the runtime calls these functions
// and nothing else of it; a rename there is an edit here alone. A recipe runs once when written and
// once more when the stage lands, over the realm's values at that moment, so it must be a function
// of its `read`: Sorus refuses to make a box inside one.
import { type Realm, Stage, type UpdateRecipe } from "@frondruntime/sorus-effect";

/** Writes held back until `landStage` lands them, or `dropStage` discards them. */
export type CallStage = Stage;

/**
 * Opens a stage over `realm`, named for errors and inspection. A visible one shows its writes in
 * the realm while it is open, as `landStage` would land them now, and `dropStage` takes them back.
 */
export const openStage = (realm: Realm, name: string, visible: boolean): CallStage =>
  Stage.make(realm, { name, visible });

/** Runs `recipe` against the stage at once and keeps it for the landing. No box changes. */
export const writeStage = (stage: CallStage, recipe: UpdateRecipe): void => {
  Stage.update(stage, recipe);
};

/** A visible stage stopped by a replay. The recipe can even throw `undefined`. */
export const stoppedStage = (stage: CallStage): { readonly failure: unknown } | undefined => {
  const state = Stage.inspect(stage);
  return state.status === "open" && state.visible && !state.showing ? state : undefined;
};

/**
 * Lands what the stage holds, nested in the Sorus update already open. A recipe that throws as it
 * replays drops the stage, undoes only its own writes, and rethrows.
 */
export const landStage = (stage: CallStage): void => {
  Stage.apply(stage);
};

/** Discards what the stage holds. Does nothing to a stage already landed or dropped. */
export const dropStage = (stage: CallStage): void => {
  Stage.drop(stage);
};
