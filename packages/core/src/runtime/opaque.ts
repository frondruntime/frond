// A body declared with `defects: "opaque"` may throw text the author never sealed, such as an
// exception raised while decoding a password. Its defect is replaced where the runtime runs the
// body, inside the body's span, so no outlet the runtime feeds (a report, the span, a log line,
// devtools, a caller's outcome) sees the original message, cause or stack.
import { Cause, Effect } from "effect";
import { isFiled } from "../report";

/** The one error an opaque body's defect becomes: it names the body and nothing else. */
export class OpaqueDefect extends Error {
  constructor(where: string) {
    super(`${where} crashed`);
    this.name = "OpaqueDefect";
    // The stack would name the runtime's frames, not the body's, so it holds only the message.
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * `effect`, whose every defect is replaced by an `OpaqueDefect` naming `where` when `opaque`.
 * Typed failures, interrupts and a defect already sealed pass as they are, and so does a call's answer the body dies with,
 * as `Effect.orDie` makes: that occurrence is another body's, already filed under its own report.
 * The replacement runs even when the body ends by interruption, as a finalizer that dies while the
 * runtime stops it does, since an interruptible handler would be skipped.
 */
export const opaqueDefects = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  opaque: boolean | undefined,
  where: string
): Effect.Effect<A, E, R> =>
  opaque === true
    ? Effect.uninterruptibleMask((restore) =>
        Effect.catchCauseIf(restore(effect), Cause.hasDies, (cause) =>
          Effect.failCause(
            Cause.fromReasons(
              cause.reasons.map((reason) =>
                Cause.isDieReason(reason) &&
                !isFiled(reason.defect) &&
                !(reason.defect instanceof OpaqueDefect)
                  ? Cause.makeDieReason(new OpaqueDefect(where))
                  : reason
              )
            )
          )
        )
      )
    : effect;
