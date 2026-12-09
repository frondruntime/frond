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

// The entries a wrap gave each failure object it met. Effect's `retry` fails again with a fresh
// cause once it gives up, which holds no label, so the failure itself still finds its wrap's.
const byFailure = new WeakMap<object, LabelShape>();

/** Keeps `entries` for `failure`, read when a cause that holds it lost its label. */
export const keepFor = (failure: unknown, entries: LabelShape): void => {
  if (typeof failure === "object" && failure !== null) {
    byFailure.set(failure, entries);
  }
};

/** The entries a failure object kept from the last wrap it passed, if any. */
export const keptFor = (failure: unknown): LabelShape | undefined =>
  typeof failure === "object" && failure !== null ? byFailure.get(failure) : undefined;

/**
 * The entries `failure` takes from a wrap: the label on the reason of `cause` that holds it, else
 * what the failure object kept.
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
  return keptFor(failure);
};
