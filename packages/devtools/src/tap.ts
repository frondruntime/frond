// A tap: what a runtime hands devtools at its start, for what an attachment made later cannot read
// on its own. A runtime takes its reporters and the loggers of its context when it starts, so the
// app makes a tap first, passes `tap.reporter` in `RuntimeOptions.reporters` and `tap.logger` to
// its loggers, and hands the tap to the attachment. The tap keeps each failure report and each log
// line in a sliding buffer until an attachment connects, then hands each to that attachment as it
// arrives, so the hub's log holds the runtime's reports and log lines beside its events.
//
// A tap is for one runtime: it does not tell runtimes apart, so a second runtime that reports or
// logs through it lands in the same log, where each report's `runtime` and each line's
// `frond.runtime.id` still name it. It runs no author code, and its reporter and logger never
// fail or throw. Like every devtools export that runs code in an app, its name is the production
// guard.
import type { Frond } from "@frondruntime/core";
import { Cause, Effect, Logger, References } from "effect";
import { type Encoded, encode } from "./encoder";
import type { LogLine } from "./protocol";

/** What a tap is made with. */
export interface TapOptions {
  /**
   * How many reports and log lines wait for an attachment before the oldest is dropped: a whole
   * number, at least 1. The default is 1024.
   */
  readonly capacity?: number;
}

/** A tap; see the module comment. */
export interface Tap {
  /**
   * The reporter to start the runtime with, in `RuntimeOptions.reporters`. It takes `expected`
   * reports beside `report` ones, each marked by its `report` field.
   */
  readonly reporter: Frond.Reporter;
  /** The logger to add to the runtime's context, as with `Logger.layer([tap.logger], ...)`. */
  readonly logger: Logger.Logger<unknown, void>;
}

/** One report or log line as the tap took it, with its number: 1 for the first the tap took. */
export type Tapped =
  | { readonly _tag: "Reported"; readonly report: Frond.Report; readonly number: number }
  | { readonly _tag: "Logged"; readonly log: LogLine; readonly number: number };

interface TapState {
  readonly capacity: number;
  readonly buffer: Array<Tapped>;
  taken: number;
  // The number of the report or line an attachment sent last, kept here so a later attachment
  // counts only what was lost since, not what an earlier one already sent.
  sent: number;
  listener: ((tapped: Tapped) => void) | undefined;
}

// Each tap's state, kept off the value the app holds so the tap stays two plain fields.
const states = new WeakMap<Tap, TapState>();

const defaultCapacity = 1024;

type Unnumbered =
  | { readonly _tag: "Reported"; readonly report: Frond.Report }
  | { readonly _tag: "Logged"; readonly log: LogLine };

const take = (state: TapState, tapped: Unnumbered): void => {
  state.taken += 1;
  const numbered: Tapped = { ...tapped, number: state.taken };
  if (state.listener !== undefined) {
    state.listener(numbered);
    return;
  }
  state.buffer.push(numbered);
  if (state.buffer.length > state.capacity) {
    state.buffer.shift();
  }
};

// An annotation's value or a message part, as JSON-safe data; the encoder never throws.
const encodeAll = (values: Readonly<Record<string, unknown>>): Record<string, Encoded> => {
  const encoded: Record<string, Encoded> = {};
  for (const [key, value] of Object.entries(values)) {
    encoded[key] = encode(value);
  }
  return encoded;
};

const lineOf = (options: Logger.Options<unknown>): LogLine => {
  const { cause, date, fiber, logLevel, message } = options;
  const parts = Array.isArray(message) ? message : [message];
  const annotations = encodeAll(fiber.getRef(References.CurrentLogAnnotations));
  const line = {
    level: logLevel.toUpperCase(),
    at: date.getTime(),
    message: encode(parts.length === 1 ? parts[0] : parts),
    annotations,
  };
  return cause.reasons.length === 0 ? line : { ...line, cause: Cause.pretty(cause) };
};

/**
 * Makes a tap; see the module comment. Throws a `RangeError` when `capacity` is not a whole number
 * of at least 1.
 */
export const DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED = (
  options: TapOptions = {}
): Tap => {
  const capacity = options.capacity ?? defaultCapacity;
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new RangeError(`capacity must be a whole number of at least 1, got ${capacity}`);
  }
  const state: TapState = { capacity, buffer: [], taken: 0, sent: 0, listener: undefined };
  const tap: Tap = {
    reporter: {
      name: "frond.devtools.tap",
      // An expected failure, such as a sign-in the app answers on screen, is what an agent needs
      // to explain what it sees, so the tap takes those too; a production reporter does not.
      expected: true,
      receive: (report) => Effect.sync(() => take(state, { _tag: "Reported", report })),
    },
    logger: Logger.make((logged) => {
      try {
        take(state, { _tag: "Logged", log: lineOf(logged) });
      } catch {
        // A line the tap cannot read is left out, so logging never throws at the app.
      }
    }),
  };
  states.set(tap, state);
  return tap;
};

/** The number of the report or line an attachment sent last through `tap`; 0 before any. */
export const sentThrough = (tap: Tap): number => states.get(tap)?.sent ?? 0;

/** Records that an attachment sent the report or line numbered `number` through `tap`. */
export const markSentThrough = (tap: Tap, number: number): void => {
  const state = states.get(tap);
  if (state !== undefined) {
    state.sent = number;
  }
};

/**
 * Hands `listener` what the tap kept, oldest first, then each report and line as it arrives,
 * until the answered function disconnects it. A second connect takes the place of the first.
 */
export const connect = (tap: Tap, listener: (tapped: Tapped) => void): (() => void) => {
  const state = states.get(tap);
  if (state === undefined) {
    return () => undefined;
  }
  for (const tapped of state.buffer.splice(0)) {
    listener(tapped);
  }
  state.listener = listener;
  return () => {
    if (state.listener === listener) {
      state.listener = undefined;
    }
  };
};
