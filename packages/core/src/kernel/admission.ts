// Admission is four insert rules over the running call and the inbox. Nothing waits for a turn: a
// call is placed, answered, or both, when it arrives. A call meets the calls of its name, and joins
// only one made with the same input, which its text names.
import type { Call, CallerAnswer } from "./cell";
import { idsOf, withWaiter } from "./waiters";

/**
 * How a call meets one already in flight on the lane. `admit` alone decides it, so no call ever
 * waits for a turn.
 */
export type Admission = "queue" | "reject" | "join" | "latest";

interface Admitted {
  readonly inbox: ReadonlyArray<Call>;
  readonly running: Call | undefined;
  readonly answers: ReadonlyArray<readonly [number, CallerAnswer]>;
  /**
   * `latest` ends the running call of its name. A call already ending was interrupted once, so it is
   * only marked superseded and never interrupted again.
   */
  readonly interrupt: boolean;
}

/** The answer of a call superseded under `latest`. */
export const superseded: CallerAnswer = { _tag: "Interrupted", reason: "Superseded" };

/**
 * Whether the owners of `call` have all left it, which ends it. An operation's callers own it
 * together; a refresh is the node's own, so it ends for no caller, and its callers only listen.
 */
export const deserted = (call: Call): boolean =>
  call.kind === "operation" && call.callers.size === 0;

/**
 * A running call whose job was already interrupted: superseded by `latest`, or left by every
 * caller. A call arriving meets it as finished work, so it never joins an interruption another
 * caller caused, and the job is never interrupted twice.
 */
const ending = (call: Call): boolean => call.superseded || deserted(call);

// The running call named `name`, unless it is ending.
const currentOf = (running: Call | undefined, name: string): Call | undefined =>
  running !== undefined && running.name === name && !ending(running) ? running : undefined;

/**
 * The newest call named `name` still in flight: the running one unless it is ending, else the last
 * one queued. A `latest` call of that name joins it when made with the same input and supersedes
 * it otherwise, and a refresh handed no params aims at its input.
 */
export const newestOf = (
  running: Call | undefined,
  inbox: ReadonlyArray<Call>,
  name: string
): Call | undefined => currentOf(running, name) ?? inbox.findLast((other) => other.name === name);

export const admit = (
  running: Call | undefined,
  inbox: ReadonlyArray<Call>,
  call: Call
): Admitted => {
  const same = (other: Call) => other.name === call.name;
  const sameInput = (other: Call) => same(other) && other.text === call.text;
  const current = currentOf(running, call.name);
  // Adds the call's caller to `joined`, the running call or one in the inbox.
  const join = (joined: Call): Admitted => {
    const grown: Call = {
      ...joined,
      callers: idsOf(call.callers).reduce(withWaiter, joined.callers),
    };
    return joined === running
      ? { inbox, running: grown, answers: [], interrupt: false }
      : {
          inbox: inbox.map((other) => (other === joined ? grown : other)),
          running,
          answers: [],
          interrupt: false,
        };
  };
  switch (call.admission) {
    case "queue":
      return { inbox: [...inbox, call], running, answers: [], interrupt: false };
    case "reject":
      // Refused only by a call of its name in flight, so a call of another name, such as a
      // refresh the runtime started for a stale value, never refuses it; it queues behind.
      return current === undefined && !inbox.some(same)
        ? { inbox: [...inbox, call], running, answers: [], interrupt: false }
        : { inbox, running, answers: [[call.id, { _tag: "Rejected" }]], interrupt: false };
    case "join": {
      // A call made with another input queues behind, and runs with its own.
      const joined = current !== undefined && sameInput(current) ? current : inbox.find(sameInput);
      return joined === undefined
        ? { inbox: [...inbox, call], running, answers: [], interrupt: false }
        : join(joined);
    }
    case "latest": {
      // The newest call of its name still in flight is the one `latest` would run: made with the
      // same input, it is joined rather than restarted; made with another, it is superseded.
      // One that supersedes the queued calls meets the last one queued first, since that one is
      // what would land last.
      const queued = inbox.filter(same);
      const newest =
        call.supersedesQueued === true
          ? (queued.at(-1) ?? current)
          : newestOf(running, inbox, call.name);
      if (newest !== undefined && sameInput(newest)) {
        return join(newest);
      }
      const answers = queued.flatMap((other) =>
        idsOf(other.callers).map((id) => [id, superseded] as const)
      );
      if (call.supersedesQueued === true && current !== undefined && sameInput(current)) {
        return { ...join(current), inbox: inbox.filter((other) => !same(other)), answers };
      }
      const named = running !== undefined && same(running) ? running : undefined;
      return {
        inbox: [...inbox.filter((other) => !same(other)), call],
        running: named === undefined || named.superseded ? running : { ...named, superseded: true },
        answers,
        interrupt: current !== undefined,
      };
    }
  }
};
