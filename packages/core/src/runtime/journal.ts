// The journal an operation call's body is handed: its stages and its validity words, as the
// interpreter carries them out. A stage opened directly in the body is a Sorus stage over the realm,
// kept on the call's record so the close that gives up on the call drops it. As its section
// succeeds, a job of its own lands it in one update together with the section's last validity word,
// if the call still runs on its incarnation then; otherwise it is dropped and the body goes on. A
// stage opened in another is a Sorus savepoint, applied into its parent at once on success. A
// stage, a write or a word under a stage that has ended is refused, as from a finalizer its section
// registered. Every stage is landed or dropped as its section ends, and a recipe's throw is kept on
// the call's record, where `stageAnswer` reads it. A word said outside any stage applies at once,
// in a job of its own.
import { Stage } from "@frondruntime/sorus-effect";
import { Cause, Effect, Exit } from "effect";
import type { JournalShape, Stage as JournalStage, Recipe, StageOptions } from "../journal";
import type { Word } from "../kernel/cell";
import { live } from "../kernel/lane";
import { type CallRecord, type InstanceState, marksOf, reportDefect } from "./instanceState";
import type { Commits, Jobs } from "./job";
import { OpaqueDefect } from "./opaque";
import { type CallStage, dropStage, landStage, openStage, stoppedStage, writeStage } from "./stage";

// The journal's own view of a stage it opened: the Sorus stage, the stage it was opened in, and
// the last validity word its section said.
interface Held extends JournalStage {
  readonly stage: CallStage;
  readonly parent: Held | undefined;
  word: Word | undefined;
  // Set as the section ends, whatever the stage does then. A stage dropped while its section still
  // runs, because the call was given up, is not ended: its section's writes stay quiet.
  ended: boolean;
}

const heldOf = (open: JournalStage): Held => open as Held;

const isOpen = (stage: CallStage): boolean => Stage.inspect(stage).status === "open";

// The answer of a section whose optimistic stage stopped: the recipe's throw, beside any other
// defect the section ended in.
export const replayDefect = <A, E>(defect: unknown, cause: Cause.Cause<E>): Exit.Exit<A, E> =>
  Exit.failCause(
    Cause.fromReasons([
      Cause.makeDieReason(defect),
      ...cause.reasons.filter(
        (reason) => Cause.isDieReason(reason) && !Object.is(reason.defect, defect)
      ),
    ])
  );

/**
 * `effect`, a call's body with its scope, answered with the throw of a stage's recipe: the one the
 * record kept, or else one a stage still open stopped on, such as a stage a fiber the body forked
 * holds until the call's fiber ends. The throw owns the answer beside the body's other defects,
 * however the body ended, a timeout or an interruption included.
 */
export const stageAnswer = <A, E>(
  record: CallRecord,
  effect: Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.exit(restore(effect)), (ended) => {
      let thrown = record.replayed;
      for (const stage of record.blocks) {
        thrown ??= stoppedStage(stage);
      }
      return thrown === undefined
        ? ended
        : replayDefect<A, E>(thrown.failure, Exit.isFailure(ended) ? ended.cause : Cause.empty);
    })
  );

/**
 * The journal of the call `record` holds, running as `job` on `shared`. A body whose defects are
 * opaque passes the name its defect gives as `sealed`: a recipe's throw becomes that defect before
 * Sorus sees it, so the realm's `onError` never reads its text either.
 */
export const callJournal = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  job: number,
  record: CallRecord,
  name: string,
  sealed: string | undefined
): JournalShape => {
  // The call still runs on the incarnation it started on: the lane's running call, and the record
  // the instance keeps for it, which a close that gave up on it has removed.
  const running = () => live(shared.cell, job) && shared.calls?.get(job) === record;
  // What a recipe last threw on a replay, so a throw as a stage lands or applies is told to be
  // the recipe's, and not Sorus refusing it or a watcher's, which are the section's alone, by
  // being that same value.
  let recipeThrow: { readonly failure: unknown } | undefined;
  const threwByRecipe = (failure: unknown) =>
    recipeThrow !== undefined && Object.is(recipeThrow.failure, failure);

  // The one way a root stage ends: it lands when `land` says so, the call still runs and no
  // replay stopped it, and is dropped otherwise, or when its landing throws. Either way it leaves
  // the record's blocks only then, so the close that gives up on the call drops whatever is still
  // open. A recipe's throw, as the stage lands or as it replayed while shown, is kept on the
  // record, where it owns the call's answer however the body ended. Any other throw as it lands,
  // such as Sorus refusing it over a child stage still open or a watcher's, is handed back to the
  // section alone, so a finalizer's landing does not take the answer from the body's failure.
  const endRoot = (
    held: Held,
    land: boolean,
    commits?: Commits
  ): { readonly failure: unknown } | undefined => {
    let thrown = stoppedStage(held.stage);
    let replayed = thrown !== undefined;
    if (land && thrown === undefined) {
      recipeThrow = undefined;
      try {
        landStage(held.stage);
        // The revision moves in the update that lands the stage, as its writes show.
        shared.revision += 1;
        if (commits !== undefined) jobs.touch(commits);
      } catch (failure) {
        thrown = { failure };
        replayed = threwByRecipe(failure);
      }
    }
    dropStage(held.stage);
    record.blocks.delete(held.stage);
    if (replayed) record.replayed = thrown;
    return thrown;
  };

  // Lands a root stage and its word in one job, or drops it; answers a recipe's throw as it lands,
  // which becomes the section's defect.
  const landRoot = (held: Held): Effect.Effect<{ readonly failure: unknown } | undefined> =>
    Effect.callback((resume) => {
      let thrown: { readonly failure: unknown } | undefined;
      jobs.postSteps(
        "Landed",
        (commits) => {
          const lands = shared.options.stopped?.() !== true && running();
          thrown = endRoot(held, lands, commits);
          if (lands && thrown === undefined && held.word !== undefined) {
            jobs.apply(
              { _tag: "Word", job, word: held.word, at: shared.clock.currentTimeMillisUnsafe() },
              commits
            );
          }
        },
        () => resume(Effect.succeed(thrown))
      );
    });

  const open = (options: StageOptions | undefined, parent: Held | undefined): Held => {
    // A stage opened once the call stopped running, from a finalizer the close gave up on, shows
    // nothing: it would only be dropped, after the call's answer.
    if (parent === undefined) {
      const shows =
        options?.optimistic === true && running() && shared.options.stopped?.() !== true;
      const stage = openStage(shared.realm, name, shows);
      record.blocks.add(stage);
      return { "frond: an open journal stage": true, stage, parent, word: undefined, ended: false };
    }
    if (options?.optimistic !== undefined) {
      throw new Error(
        "frond: a stage inside another takes no optimistic option; it shows through the stage it is in"
      );
    }
    return {
      "frond: an open journal stage": true,
      stage: Stage.make(parent.stage, { name }),
      parent,
      word: undefined,
      ended: false,
    };
  };

  // Closes a stage whose section ended: a nested one applies into its parent and hands its word
  // up; a root one lands in a job. Any other end drops it, and a stage whose applying or landing
  // throws is dropped too, so no stage outlives its section. A recipe's throw, as a root stage
  // lands or as it replayed while shown, is the section's answer, a defect, beside any other
  // defect the section ended in.
  const close = <A2, E>(held: Held, ended: Exit.Exit<A2, E>): Effect.Effect<A2, E> => {
    held.ended = true;
    const answer = (thrown: { readonly failure: unknown } | undefined) =>
      thrown === undefined
        ? ended
        : replayDefect<A2, E>(thrown.failure, Exit.isFailure(ended) ? ended.cause : Cause.empty);
    if (held.parent === undefined) {
      return Exit.isSuccess(ended) && isOpen(held.stage)
        ? Effect.flatMap(landRoot(held), answer)
        : answer(endRoot(held, false));
    }
    if (Exit.isSuccess(ended) && isOpen(held.stage)) {
      recipeThrow = undefined;
      try {
        Stage.apply(held.stage);
        held.parent.word = held.word ?? held.parent.word;
        return ended;
      } catch (failure) {
        dropStage(held.stage);
        if (threwByRecipe(failure)) record.replayed = { failure };
        return answer({ failure });
      }
    }
    dropStage(held.stage);
    return ended;
  };

  // A stage, a write or a word into a stage whose section has ended: a fiber the section forked and
  // did not join, or a finalizer the section registered. It would be lost, so it is a defect, of
  // the fiber that wrote and of the runtime's report, since nothing may await that fiber.
  const late = (what: string): Effect.Effect<never> =>
    Effect.suspend(() => {
      const defect = new Error(
        `frond: ${what} into a stage of the operation "${name}" after its section ended; ` +
          "join a fiber the section forks before Journal.stage's section returns, and put " +
          "cleanup around the stage, not inside it"
      );
      reportDefect(shared, defect, record.incarnation);
      return Effect.die(defect);
    });

  // The recipe, marking a throw on a replay as the recipe's, not Sorus's or a watcher's, and, in an
  // opaque body, replacing it with the body's defect. Its first run is the write itself, inside the
  // body, which may catch the throw and seals it at its own boundary.
  const kept = (recipe: Recipe): Recipe => {
    let replay = false;
    return (read, write) => {
      if (!replay) {
        replay = true;
        recipe(read, write);
        return;
      }
      try {
        recipe(read, write);
      } catch (failure) {
        recipeThrow = { failure: sealed === undefined ? failure : new OpaqueDefect(sealed) };
        throw recipeThrow.failure;
      }
    };
  };

  const wordNow = (word: Word): Effect.Effect<void> =>
    Effect.callback<void>((resume) => {
      jobs.postBuilt(
        word._tag === "Invalidate" ? "Invalidate" : "Word",
        () => {
          const at = shared.clock.currentTimeMillisUnsafe();
          return word._tag === "Invalidate"
            ? { _tag: "Invalidate", at, incarnation: record.incarnation }
            : { _tag: "Word", job, word, at };
        },
        () => resume(Effect.void)
      );
    });

  return {
    stage: (section, options, parent) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(
          // A stage the body may not open, such as an optimistic one inside another, is a defect.
          // So is one under a stage that has ended or was dropped: it has nothing to land into.
          Effect.suspend(() => {
            const outer = parent === undefined ? undefined : heldOf(parent);
            return outer !== undefined && (outer.ended || !isOpen(outer.stage))
              ? late("Journal.stage")
              : Effect.sync(() => open(options, outer));
          }),
          (held) =>
            Effect.flatMap(Effect.exit(restore(Effect.suspend(() => section(held)))), (ended) =>
              close(held, ended)
            )
        )
      ),
    update: (open, recipe: Recipe) =>
      Effect.suspend(() => {
        const held = heldOf(open);
        if (held.ended) return late("Journal.update");
        // A stage dropped because the call was given up takes no more writes, quietly.
        if (isOpen(held.stage)) writeStage(held.stage, kept(recipe));
        return Effect.void;
      }),
    say: (said, open) =>
      Effect.suspend(() => {
        if (open !== undefined && heldOf(open).ended) return late(`Journal.${said}`);
        if (shared.rule.policy === "static") return Effect.void;
        const word: Word =
          said === "invalidate"
            ? { _tag: "Invalidate" }
            : { _tag: "Confirm", marks: marksOf(shared) };
        if (open !== undefined) {
          heldOf(open).word = word;
          return Effect.void;
        }
        return running() ? wordNow(word) : Effect.void;
      }),
  };
};
