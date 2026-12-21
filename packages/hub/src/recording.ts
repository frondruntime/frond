// A recording of the owner's session, and both of its ends: the recorder `--record` writes it with,
// and the replay `--replay` rebuilds the hub's reads from. A recording is JSON Lines: a header
// that names its format, the protocol version and the owner's ring size, then every `Observed`,
// one per line, in the order the hub observed and applied them. A replay applies the same lines
// through the hub's own `apply`, so it builds the log the owner held, line for line.
//
// The recorder writes each line with one synchronous write on the hub's thread, as the hub
// observes it, so the file's order is the hub's, and a killed owner leaves at most its last line
// cut short, which a replay drops.
import { closeSync, fchmodSync, openSync, writeSync } from "node:fs";
import { Protocol } from "@frondruntime/devtools";
import { Duration, Effect, Exit, Schema } from "effect";
import { makeHub, Observed } from "./hub";
import { type HubReads, localReads } from "./reads";

/** A recording's first line. */
export const Header = Schema.Struct({
  _tag: Schema.Literal("Recording"),
  format: Schema.Literal(1),
  protocol: Schema.Literal(Protocol.version),
  ringSize: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});

/** The file is not a recording this hub can replay, or a line of it does not read. */
export class RecordingUnreadable extends Schema.TaggedError<RecordingUnreadable>()(
  "RecordingUnreadable",
  { message: Schema.String }
) {}

/** Writes a session to a file; see the module comment. */
export interface Recorder {
  /** Writes one line, or keeps it until `open` when the file is not open yet. */
  readonly observe: (observed: Observed) => void;
  /**
   * Empties the file, or makes it, readable by its owner alone, and writes the header and the
   * lines kept so far. Throws when the file cannot be opened.
   */
  readonly open: (ringSize: number) => void;
  /** Closes the file; a line observed after is not written. */
  readonly close: () => void;
}

/** A recorder of the file at `path`, which it touches only once it is opened. */
export const recorder = (path: string): Recorder => {
  // The lines observed before the file is open; none once it is.
  let kept: Array<string> | undefined = [];
  let file: number | undefined;

  const stop = () => {
    kept = undefined;
    if (file !== undefined) {
      closeSync(file);
      file = undefined;
    }
  };

  // The hub ignores what its observer throws, so the recorder says itself why it stopped.
  const write = (text: string) => {
    if (file === undefined) {
      return;
    }
    try {
      writeSync(file, text);
    } catch (cause) {
      process.stderr.write(`frond-hub: recording stopped: ${String(cause)}\n`);
      try {
        stop();
      } catch {
        file = undefined;
      }
    }
  };

  return {
    observe: (observed) => {
      const line = `${JSON.stringify(observed)}\n`;
      if (kept !== undefined) {
        kept.push(line);
      } else {
        write(line);
      }
    },
    open: (ringSize) => {
      if (kept === undefined) {
        return;
      }
      file = openSync(path, "w", 0o600);
      // The mode `openSync` takes applies only to a file it makes, so an older file is narrowed too.
      fchmodSync(file, 0o600);
      const header = { _tag: "Recording", format: 1, protocol: Protocol.version, ringSize };
      const lines = kept;
      kept = undefined;
      write(`${JSON.stringify(header)}\n${lines.join("")}`);
    },
    close: stop,
  };
};

/**
 * The reads of a hub of `ringSize` rebuilt from `lines` in order. A connection the lines leave
 * open is closed at the last line's time, as the owner's own stop closes it, so every runtime ends
 * detached.
 */
export const rebuild = (lines: Iterable<Observed>, ringSize: number): HubReads => {
  const hub = makeHub({ ringSize, answerTimeout: Duration.zero });
  const open = new Set<number>();
  let at = 0;
  for (const line of lines) {
    hub.apply(line);
    at = line.at;
    if (line._tag === "Received") {
      open.add(line.connection);
    } else if (line._tag === "Closed") {
      open.delete(line.connection);
    }
  }
  for (const connection of open) {
    hub.apply({ _tag: "Closed", connection, at });
  }
  return localReads(hub);
};

const decodeHeader = Schema.decodeUnknownExit(Schema.fromJsonString(Header));
const decodeObserved = Schema.decodeUnknownExit(Schema.fromJsonString(Observed));

const utf8 = new TextDecoder("utf-8", { fatal: true });

// A file's lines, each decoded as UTF-8 on its own, so a byte that is not UTF-8 fails with its
// line's number instead of reading as U+FFFD. A kill can cut the last line inside a character, so
// a last line that does not decode is kept as text no line reads as, for the caller to drop.
const linesOf = (bytes: Uint8Array): Effect.Effect<Array<string>, RecordingUnreadable> =>
  Effect.gen(function* () {
    const lines: Array<string> = [];
    let start = 0;
    while (true) {
      const end = bytes.indexOf(0x0a, start);
      const line = bytes.subarray(start, end === -1 ? bytes.length : end);
      try {
        lines.push(utf8.decode(line));
      } catch {
        if (end !== -1) {
          return yield* new RecordingUnreadable({
            message: `Line ${lines.length + 1} is not UTF-8 text, so no frond-hub recorded it.`,
          });
        }
        lines.push("");
      }
      if (end === -1) {
        return lines;
      }
      start = end + 1;
    }
  });

/**
 * The reads of the hub a recording rebuilds, from its text or its file's bytes. Fails when its
 * first line is not the header of a recording of this protocol version, or a line other than the
 * last does not read; a last line with no newline after it that does not read was cut short by a
 * kill, and is dropped.
 */
export const replay = (
  recording: string | Uint8Array
): Effect.Effect<HubReads, RecordingUnreadable> =>
  Effect.gen(function* () {
    const lines = typeof recording === "string" ? recording.split("\n") : yield* linesOf(recording);
    const header = decodeHeader(lines[0]);
    if (Exit.isFailure(header)) {
      return yield* new RecordingUnreadable({
        message:
          `Line 1 is not the header of a frond-hub recording of format 1 and protocol version ` +
          `${Protocol.version}: record the session again with this frond-hub.`,
      });
    }
    // The text after the last newline: empty when the text ends in one.
    const last = lines.length - 1;
    const observed: Array<Observed> = [];
    for (let index = 1; index < lines.length; index += 1) {
      const decoded = decodeObserved(lines[index]);
      if (Exit.isSuccess(decoded)) {
        observed.push(decoded.value);
      } else if (index !== last) {
        return yield* new RecordingUnreadable({
          message:
            `Line ${index + 1} is not a frame or a close a frond-hub recorded; only the last ` +
            "line may be cut short, by a hub that was killed.",
        });
      }
    }
    return rebuild(observed, header.value.ringSize);
  });
