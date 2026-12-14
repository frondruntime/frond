// How a failure is classified for its report: by its error class, which knows what the failure
// means, and by a wrap around a call in a body, for an error the app does not own or for one use.
//
// An app's error extends `Frond.Failure.Tagged(tag)<Fields>(entry)`, whose entry is required: a
// constant, or a function of the failure, such as one that reads a status. A wire error decoded
// by Effect Schema extends `Frond.Failure.SchemaTagged<Self>()(tag, fields, entry)`. Either
// installs the `classification` method, which a class that cannot use them writes by hand.
//
// `Frond.Failure.classify(effect, entries)` labels the failures `effect` ends in: its entry for a
// failure's tag wins over the class's own, its `default` applies only below it. The label rides on
// the Effect cause, on failure reasons alone, so a defect or an interrupt inside the wrap is never
// classified by it. A cause rebuilt after the wrap, as `Effect.retry` or a `catch` fails again,
// holds no label, so a wrap meant to hold across a retry goes around the whole retry. Nested
// wraps merge per tag, and the outer one wins for the tags it names.
//
// A failure with no label and no class classification reads as
// `{ recovery: "unknown", report: "report" }`. The report reads the classification once, where
// the body that met the failure ends. A failure a call into another node answered was reported
// there, and keeps that report: a wrap around such a call does not reclassify it, so a wrap around nothing but such calls does not compile.
import { Cause, Context, Data, Effect, Schema } from "effect";
import { entriesOf, Label, type LabelShape } from "./failureLabel";
import type { ReadError } from "./runtime/answer";

/** Whether a new attempt the host starts can succeed. */
export type Recovery = "retry" | "terminal" | "none" | "unknown";

/** Where a failure goes: to the error tracker, counted only, or nowhere. */
export type Reporting = "report" | "expected" | "silent";

type TagOf<Failure> = Failure extends { readonly _tag: infer Tag extends string } ? Tag : never;

// An error's own fields: never its message, its tag, or what every Effect error has. A
// classification of no failure in particular has none, so a `default` sends no field.
type FieldOf<Failure> = [Failure] extends [never]
  ? never
  : Exclude<keyof Failure, keyof Cause.YieldableError | "_tag"> & string;

/**
 * How a failure of type `Failure` is reported: its two axes, the fields of its own safe to send,
 * and its fingerprint group. A classification of no failure in particular lists no fields.
 */
export interface Classification<Failure = never> extends ClassificationOf<FieldOf<Failure>> {}

/** A classification by the fields it may list, as the runtime reads one. */
export interface ClassificationOf<Field extends string> {
  readonly recovery: Recovery;
  readonly report: Reporting;
  readonly fields?: ReadonlyArray<Field>;
  readonly group?: string;
}

/** The method an error class answers its classification by. */
export const classification: unique symbol = Symbol.for("frond/Failure/classification");

/** An error that classifies itself: what `Tagged` and `SchemaTagged` install. */
export interface Classified<Failure> {
  [classification](): Classification<Failure>;
}

/** A class's entry: a constant, or a function of the failure. */
export type Entry<Failure> =
  | Classification<Failure>
  | ((failure: Failure) => Classification<Failure>);

/**
 * A tagged error whose classification is part of its class:
 * `class Full extends Frond.Failure.Tagged("Full")<{ seats: number }>(entry) {}`. The entry is
 * required, so an error made this way cannot be left unclassified.
 */
export const Tagged =
  <Tag extends string>(tag: Tag) =>
  <Fields extends Record<string, unknown> = Record<never, never>>(
    entry: Entry<Cause.YieldableError & { readonly _tag: Tag } & Readonly<Fields>>
  ) => {
    type Failure = Cause.YieldableError & { readonly _tag: Tag } & Readonly<Fields>;
    const Base = Data.TaggedError(tag)<Fields>;
    // A class cannot extend a constructor whose instance type is still generic, so the base is
    // erased here, and the answer is typed as the base's constructor with the method added.
    const Erased = Base as unknown as new (input: never) => Cause.YieldableError;
    class Made extends Erased {
      [classification](): Classification<Failure> {
        return typeof entry === "function" ? entry(this as unknown as Failure) : entry;
      }
    }
    return Made as unknown as new (
      ...input: ConstructorParameters<typeof Base>
    ) => Failure & Classified<Failure>;
  };

/**
 * A tagged error checked and decoded by Effect Schema, whose classification is part of its class:
 * `class Gone extends Frond.Failure.SchemaTagged<Gone>()("Gone", { id: Schema.String }, entry) {}`.
 * The entry's function reads the decoded fields.
 */
export const SchemaTagged =
  <Self>() =>
  <Tag extends string, const Fields extends Schema.Struct.Fields>(
    tag: Tag,
    fields: Fields,
    entry: Entry<{ readonly _tag: Tag } & Schema.Struct.Type<Fields>>
  ): Schema.Class<
    Self,
    Schema.TaggedStruct<Tag, Fields>,
    Cause.YieldableError & Classified<{ readonly _tag: Tag } & Schema.Struct.Type<Fields>>
  > => {
    // `Schema.TaggedError` types its class only once `Self` is known, which it is not in here:
    // the answer's type above is the one it makes for `Self`.
    type Failure = { readonly _tag: Tag } & Schema.Struct.Type<Fields>;
    const Base = Schema.TaggedError<Self>()(tag, fields) as unknown as new (
      input: never
    ) => Cause.YieldableError;
    class Made extends Base {
      [classification](): Classification<Failure> {
        return typeof entry === "function" ? entry(this as unknown as Failure) : entry;
      }
    }
    return Made as unknown as Schema.Class<
      Self,
      Schema.TaggedStruct<Tag, Fields>,
      Cause.YieldableError & Classified<{ readonly _tag: Tag } & Schema.Struct.Type<Fields>>
    >;
  };

/**
 * The entries a wrap gives the failures of `Failure` by tag, each typed by the failure of its tag,
 * and its `default` for a failure no entry names.
 */
export type Classifications<Failure> = {
  readonly [Tag in TagOf<Failure>]?: Classification<Extract<Failure, { readonly _tag: Tag }>>;
} & { readonly default?: Classification };

/** What a wrap around an Effect with no failure of its own to classify is refused with. */
export type NothingToClassify =
  "frond: this wrap classifies nothing: the Effect has no failure of its own; a failure a call into another node answered keeps the report built where it failed";

// A read or a call's answer is reported where it failed, so a wrap reads only the rest.
type OwnFailure<Failure> = Exclude<Failure, ReadError<unknown>>;

/** The entries a wrap around an Effect failing with `Failure` takes. */
export type EntriesFor<Failure> = [OwnFailure<Failure>] extends [never]
  ? NothingToClassify
  : Classifications<OwnFailure<Failure>>;

/**
 * Classifies the failures `effect` ends in: `Frond.Failure.classify(effect, { Tag: entry })`.
 * Its entry for a failure's tag wins over the class's own, and its `default` applies below the
 * class's own. A wrap outside another wins for the tags it names.
 */
export const classify = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  entries: EntriesFor<E>
): Effect.Effect<A, E, R> => {
  const own = entries as LabelShape;
  return Effect.catchCauseIf(
    effect,
    (cause) => cause.reasons.some((reason) => reason._tag === "Fail"),
    (cause) =>
      Effect.failCause(
        Cause.fromReasons(
          cause.reasons.map((reason) => {
            if (reason._tag !== "Fail") {
              return reason;
            }
            const label = Context.getOrUndefined(Cause.reasonAnnotations(reason), Label);
            const inner = label === undefined ? undefined : entriesOf(label, reason.error);
            const entries = inner === undefined ? own : { ...inner, ...own };
            return reason.annotate(Context.make(Label, { failure: reason.error, entries }), {
              overwrite: true,
            });
          })
        )
      )
  );
};
