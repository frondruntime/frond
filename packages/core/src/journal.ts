// The journal: how an operation body writes its node's boxes and moves its validity. A body opens
// a stage with `Journal.stage((stage) => section)`, a Sorus stage over the node's realm; the
// section writes into it with `Journal.update(stage, recipe)`, and when the section succeeds the
// stage lands in one update, with the validity word the section said, while the call still runs.
// A section that fails, dies or is interrupted drops its stage. A stage that landed stays landed
// whatever the call does later: it is a fact the body recorded, such as a backend write that went
// through. A stage opened inside another is a Sorus savepoint: it lands into the outer stage, which
// lands or drops all of it.
//
// A write names its stage, and only the section has it, so a write outside any stage does not
// compile: TypeScript reads it as "Cannot find name 'stage'". A stage carried out of its section,
// into a fiber the section forked and did not join, is refused as it writes, as a defect the
// runtime reports. A stage closed in a finalizer, as a body that records "outcome unknown" on its
// way out does, lands while the call's body still runs on the incarnation it started on, even when
// the call timed out, was superseded or lost its callers.
import type { UpdateRecipe } from "@frondruntime/sorus-effect";
import { Context, Effect } from "effect";

/**
 * A write into the open stage: a Sorus recipe. It runs once now and once more as the stage lands,
 * over the values then, so it must be a function of its `read`.
 */
export type Recipe = UpdateRecipe;

/** How a stage opens. */
export interface StageOptions {
  /**
   * `true` shows the section's writes at once, over earlier visible stages, as an optimistic
   * change: they land as the section succeeds and are taken back otherwise. Only a stage opened
   * directly in the body takes it; a stage inside another shows through its parent. Every read
   * at rest sees the writes meanwhile, so a guard in another node's optimistic recipe can throw
   * on a value this section later takes back. A section whose call ends early, by a timeout, an
   * interruption or its incarnation ending, takes its writes back with the call's answer.
   */
  readonly optimistic?: boolean;
}

/**
 * A stage of the running call, handed to the section `Journal.stage` runs. Write into it with
 * `Journal.update(stage, recipe)` while the section runs.
 */
export interface Stage {
  readonly "frond: an open journal stage": true;
}

/** The journal of the running operation call: what `Journal.stage` and the words run on. */
export interface JournalShape {
  readonly stage: <A, E, R>(
    section: (stage: Stage) => Effect.Effect<A, E, R>,
    options: StageOptions | undefined,
    parent: Stage | undefined
  ) => Effect.Effect<A, E, R>;
  readonly update: (stage: Stage, recipe: Recipe) => Effect.Effect<void>;
  readonly say: (word: "invalidate" | "confirm", stage: Stage | undefined) => Effect.Effect<void>;
}

/** The running operation call's journal. Frond provides it to an operation body, and nowhere else. */
export class Journal extends Context.Service<Journal, JournalShape>()("frond/Journal") {}

// The innermost stage the running fiber is in: the parent of a stage opened there, and the stage
// a validity word goes into. Only `Journal.stage` sets it, and nothing requires it.
const Current = Context.Reference<Stage | undefined>("frond/Journal/Current", {
  defaultValue: () => undefined,
});

/**
 * Runs `section` with a new stage, as `Stage.scoped` does: on success its writes and its validity
 * word land in one update while the call still runs, or land into the enclosing stage; on failure,
 * a defect or an interruption they are dropped. Answers what the section answers.
 */
export const stage = <A, E, R>(
  section: (stage: Stage) => Effect.Effect<A, E, R>,
  options?: StageOptions
): Effect.Effect<A, E, R | Journal> =>
  Effect.flatMap(Effect.service(Current), (parent) =>
    Effect.flatMap(Effect.service(Journal), (journal) =>
      journal.stage(
        (opened) => Effect.provideService(section(opened), Current, opened),
        options,
        parent
      )
    )
  );

/**
 * Writes `recipe` into `stage`, as `Stage.update` does: it runs once now against the stage and once
 * more as the stage lands. Nothing shows before the stage lands, unless it is optimistic.
 */
export const update = (stage: Stage, recipe: Recipe): Effect.Effect<void, never, Journal> =>
  Effect.flatMap(Effect.service(Journal), (journal) => journal.update(stage, recipe));

const say = (word: "invalidate" | "confirm"): Effect.Effect<void, never, Journal> =>
  Effect.flatMap(Effect.service(Current), (open) =>
    Effect.flatMap(Effect.service(Journal), (journal) => journal.say(word, open))
  );

/**
 * Marks the node's own value stale. Inside a stage it lands with the stage's writes, in the same
 * update, and is dropped with them; outside one it applies at once. A dependency's value is marked
 * through its own `validity.invalidate`, at once.
 */
export const invalidate: Effect.Effect<void, never, Journal> = say("invalidate");

/**
 * Makes the node's own value current, unless a mark came after this word. Inside a stage it lands
 * with the stage's writes; outside one it applies at once.
 */
export const confirm: Effect.Effect<void, never, Journal> = say("confirm");
