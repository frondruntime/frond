// The label a `Frond.Failure.classify` wrap leaves on each failure reason it meets, and how a
// report reads a failure's classification: the label's entry for its tag, the class's own, the
// label's default, else unclassified. Kept out of the `Frond.Failure` namespace: only the wrap
// writes the label and only the reports read it.
import { Cause, Context } from "effect";
import type { ClassificationOf } from "./failure";

/** A wrap's entries by tag, and its `default`, as the label keeps them. */
export type LabelShape = Readonly<Record<string, ClassificationOf<string> | undefined>>;

/**
 * The label a wrap leaves on a failure reason: its entries, and the failure it met. Effect copies
 * a reason's annotations to the failure `mapError` makes from it, which never passed the wrap.
 */
export interface Labeled {
  readonly failure: unknown;
  readonly entries: LabelShape;
}

/** The label a wrap leaves on a failure reason. */
export class Label extends Context.Service<Label, Labeled>()("frond/Failure/Label") {}

/**
 * What a label gives `failure`: every entry for the failure the wrap met, and only the `default`
 * for one made from it after the wrap.
 */
export const entriesOf = (label: Labeled | undefined, failure: unknown): LabelShape | undefined => {
  if (label === undefined || Object.is(label.failure, failure)) {
    return label?.entries;
  }
  const fallback = label.entries["default"];
  return fallback === undefined ? undefined : { default: fallback };
};

/**
 * The entries `failure` takes from a wrap: the label on the reason of `cause` that holds it. A
 * cause rebuilt after the wrap, as `Effect.retry` or a `catch` fails again, holds none, so a
 * wrap meant to hold across a retry goes around the whole retry.
 */
export const labelOf = (cause: Cause.Cause<unknown>, failure: unknown): LabelShape | undefined => {
  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason) && Object.is(reason.error, failure)) {
      const label = Context.getOrUndefined(Cause.reasonAnnotations(reason), Label);
      if (label !== undefined) {
        return entriesOf(label, failure);
      }
    }
  }
  return undefined;
};
