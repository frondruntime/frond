// The journal: how an operation body writes its node's boxes and moves its validity. A body opens
// a stage with `Journal.stage(section)`; the section's `Journal.write`s go into the stage, and when
// the section succeeds the stage lands in one update, with the validity word the section said,
// while the call still runs. A section that fails, dies or is interrupted drops its stage. A stage
// that landed stays landed whatever the call does later: it is a fact the body recorded, such as a
// backend write that went through. A stage opened inside another is a savepoint: it lands into the
// outer stage, which lands or drops all of it.
//
// A write needs an open stage, and a stage closes with its section, so a write outside one and a
// stage left open are both refused by the compiler. A stage closed in a finalizer, as a body that
// records "outcome unknown" on its way out does, lands while the call's body still runs on the
// incarnation it started on, even when the call timed out, was superseded or lost its callers.
import type { UpdateRecipe } from "@frondruntime/sorus-effect";
import { Context, Effect, Option } from "effect";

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
   * directly in the body takes it; a stage inside another shows through its parent.
   */
  readonly optimistic?: boolean;
}

/** One open stage, as the journal of the call that opened it holds it. */
export interface OpenStage {
  readonly "frond: an open journal stage": true;
}

/** The journal of the running operation call: what `Journal.stage` and the words run on. */
export interface JournalShape {
  readonly stage: <A, E, R>(
    section: Effect.Effect<A, E, R>,
    options: StageOptions | undefined,
    parent: OpenStage | undefined
  ) => Effect.Effect<A, E, Exclude<R, Block>>;
  readonly write: (stage: OpenStage, recipe: Recipe) => Effect.Effect<void>;
  readonly say: (
    word: "invalidate" | "confirm",
    stage: OpenStage | undefined
  ) => Effect.Effect<void>;
}

/** The running operation call's journal. Frond provides it to an operation body, and nowhere else. */
export class Journal extends Context.Service<Journal, JournalShape>()("frond/Journal") {}

/** The stage the section runs in. Only `Journal.stage` provides it. */
export class Block extends Context.Service<Block, OpenStage>()("frond/Journal/Block") {}

/**
 * Runs `section` in a new stage: on success its writes and its validity word land in one update
 * while the call still runs, or land into the enclosing stage; on failure, a defect or an
 * interruption they are dropped. Answers what the section answers.
 */
export const stage = <A, E, R>(
  section: Effect.Effect<A, E, R>,
  options?: StageOptions
): Effect.Effect<A, E, Exclude<R, Block> | Journal> =>
  Effect.flatMap(Effect.serviceOption(Block), (parent) =>
    Effect.flatMap(Effect.service(Journal), (journal) =>
      journal.stage(section, options, Option.getOrUndefined(parent))
    )
  );

/** Writes `recipe` into the open stage. Nothing shows before the stage lands, unless optimistic. */
export const write = (recipe: Recipe): Effect.Effect<void, never, Block | Journal> =>
  Effect.flatMap(Effect.service(Block), (open) =>
    Effect.flatMap(Effect.service(Journal), (journal) => journal.write(open, recipe))
  );

const say = (word: "invalidate" | "confirm"): Effect.Effect<void, never, Journal> =>
  Effect.flatMap(Effect.serviceOption(Block), (open) =>
    Effect.flatMap(Effect.service(Journal), (journal) =>
      journal.say(word, Option.getOrUndefined(open))
    )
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
