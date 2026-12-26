// The journal an operation call's body is handed: its stages and its validity words, as the
// interpreter carries them out. A stage opened directly in the body is a Sorus stage over the realm,
// kept on the call's record so the close that gives up on the call drops it. As its section
// succeeds, a job of its own lands it in one update together with the section's last validity word,
// if the call still runs on its incarnation then; otherwise it is dropped and the body goes on. A
// stage opened in another is a Sorus savepoint, applied into its parent at once on success. A word
// said outside any stage applies at once, in a job of its own.
import { Stage } from "@frondruntime/sorus-effect";
import { Effect, Exit } from "effect";
import {
  Block,
  type JournalShape,
  type OpenStage,
  type Recipe,
  type StageOptions,
} from "../journal";
import type { Word } from "../kernel/cell";
import { live } from "../kernel/lane";
import { type CallRecord, type InstanceState, marksOf } from "./instanceState";
import type { Jobs } from "./job";
import { type CallStage, dropStage, landStage, openStage, writeStage } from "./stage";

// The journal's own view of a stage it opened: the Sorus stage, the stage it was opened in, and
// the last validity word its section said.
interface Held extends OpenStage {
  readonly stage: CallStage;
  readonly parent: Held | undefined;
  word: Word | undefined;
}

const heldOf = (open: OpenStage): Held => open as Held;

const isOpen = (stage: CallStage): boolean => Stage.inspect(stage).status === "open";

/** The journal of the call `record` holds, running as `job` on `shared`. */
export const callJournal = <A>(
  shared: InstanceState<A>,
  jobs: Jobs,
  job: number,
  record: CallRecord,
  name: string
): JournalShape => {
  // The call still runs on the incarnation it started on: the lane's running call, and the record
  // the instance keeps for it, which a close that gave up on it has removed.
  const running = () => live(shared.cell, job) && shared.calls?.get(job) === record;

  // Lands a root stage and its word in one job, or drops it; answers whether it landed, and a
  // recipe's throw as it replays, which becomes the section's defect.
  const landRoot = (held: Held): Effect.Effect<boolean> =>
    Effect.flatten(
      Effect.callback<Effect.Effect<boolean>>((resume) => {
        let outcome: Effect.Effect<boolean> = Effect.succeed(false);
        jobs.postSteps(
          "Landed",
          (commits) => {
            record.blocks.delete(held.stage);
            if (shared.options.stopped?.() === true || !running()) {
              dropStage(held.stage);
              return;
            }
            try {
              landStage(held.stage);
            } catch (thrown) {
              outcome = Effect.die(thrown);
              return;
            }
            outcome = Effect.succeed(true);
            if (held.word !== undefined) {
              jobs.apply(
                { _tag: "Word", job, word: held.word, at: shared.clock.currentTimeMillisUnsafe() },
                commits
              );
            }
          },
          () => resume(Effect.succeed(outcome))
        );
      })
    );

  const open = (options: StageOptions | undefined, parent: Held | undefined): Held => {
    if (parent === undefined) {
      const stage = openStage(shared.realm, name, options?.optimistic === true);
      record.blocks.add(stage);
      return { "frond: an open journal stage": true, stage, parent, word: undefined };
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
    };
  };

  // Closes a stage whose section ended: a nested one applies into its parent and hands its word
  // up; a root one lands in a job. Any other end drops it.
  const close = <A2, E>(held: Held, ended: Exit.Exit<A2, E>): Effect.Effect<A2, E> => {
    if (Exit.isFailure(ended) || !isOpen(held.stage)) {
      if (held.parent === undefined) record.blocks.delete(held.stage);
      dropStage(held.stage);
      return ended;
    }
    if (held.parent !== undefined) {
      Stage.apply(held.stage);
      held.parent.word = held.word ?? held.parent.word;
      return ended;
    }
    return Effect.flatMap(landRoot(held), () => ended);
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
          Effect.sync(() => open(options, parent === undefined ? undefined : heldOf(parent))),
          (held) =>
            Effect.flatMap(
              Effect.exit(restore(Effect.provideService(section, Block, held))),
              (ended) => close(held, ended)
            )
        )
      ),
    write: (open, recipe: Recipe) =>
      Effect.sync(() => {
        const held = heldOf(open);
        // A fiber the section forked may write after the stage closed: such a write is lost.
        if (isOpen(held.stage)) writeStage(held.stage, recipe);
      }),
    say: (said, open) =>
      Effect.suspend(() => {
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
