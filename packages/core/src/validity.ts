// A node's result validity: whether the value it holds is current, and what makes it stale. A node
// declares a policy, `resultValidity: { policy: "static" }` by default, which never goes stale. A
// `manual` node goes stale when the app marks it so; a `timeBound` node goes stale once
// `staleAfter` has passed since its value landed, noticed by the next read, with no timer. A read
// of a stale node answers the value it holds at once and starts one refresh; a node that may go
// stale declares a refresh for that reason. The policy is an object so that later policies, and
// later fields such as an expiry, fit beside these.
import type { Computed } from "@frondruntime/sorus-effect";
import { Duration, type Effect } from "effect";
import type { Bound } from "./timeout";

/** How a node's value goes stale: never, when the app marks it, or after a time. */
export type ResultValidity =
  | { readonly policy: "static" }
  | { readonly policy: "manual" }
  | {
      readonly policy: "timeBound";
      /** How long after it landed a value goes stale: a positive finite duration. */
      readonly staleAfter: Bound;
    };

/** The policy a node's validity follows, `"static"` for a node that declares none. */
export type ValidityPolicy = ResultValidity["policy"];

/**
 * Whether the value a node holds is current: `Stale` from `staleAt`, in epoch milliseconds from the
 * runtime's clock, until a refresh lands. A node that holds no value reads `Current`.
 */
export type ValidityState =
  | { readonly _tag: "Current" }
  | { readonly _tag: "Stale"; readonly staleAt: number };

/**
 * A node's validity as a handle, a body or a dependent sees it: its state, a Sorus computed, and,
 * on a node known not to be `static`, `invalidate`. A policy that may be `static`, as a node class
 * typed without one is, offers none, since that node may have none to call.
 */
export type Validity<V extends ValidityPolicy = ValidityPolicy> = {
  /** Whether the value the node holds is current, written in the same update as the value. */
  readonly state: Computed<ValidityState>;
} & ([V] extends [Exclude<ValidityPolicy, "static">]
  ? {
      /**
       * Marks the value the node holds stale, from now: a refresh starts at once while something
       * watches the node, and at its next read otherwise. Does nothing to a node that holds no
       * value. Answers once it has been stepped, without waiting for the refresh it starts.
       */
      readonly invalidate: Effect.Effect<void>;
    }
  : unknown);

/**
 * A node's validity as its own operation's body sees it: on a node whose policy is not `static`,
 * also `confirm`, for a body that wrote the fresh value the server answered. Here `invalidate` and
 * `confirm` are noted with the call and land with it, in the update that lands its staged writes,
 * the body's last word winning: a call that fails, is interrupted or superseded, or loses its
 * callers marks nothing, so its caller marks the value stale through the handle. `state` reads the
 * value as it stands, which the call's own word has not moved.
 */
export type OperationValidity<V extends ValidityPolicy = ValidityPolicy> = Validity<V> &
  ([V] extends [Exclude<ValidityPolicy, "static">]
    ? {
        /**
         * Marks the value current, from the moment the call lands: it lands Current, and a
         * time-bound value's `staleAfter` counts from then. It applies only if the call lands,
         * an `invalidate` after it in the same body replaces it, and a mark from elsewhere after
         * it keeps the value stale.
         */
        readonly confirm: Effect.Effect<void>;
      }
    : unknown);

/** A validity as the runtime builds it, whatever policy its node declared. */
export interface ErasedValidity {
  readonly state: Computed<ValidityState>;
  /** Absent for a static node. */
  readonly invalidate?: Effect.Effect<void>;
  /** Present only on an operation's own validity, and absent for a static node. */
  readonly confirm?: Effect.Effect<void>;
}

/**
 * What moved a value's validity: `invalidate` and `staleAfter` make it stale, a refresh landing and
 * an operation's `confirm` make it current.
 */
export type ValidityCause = "invalidate" | "staleAfter" | "refresh" | "confirm";

export const current: ValidityState = Object.freeze({ _tag: "Current" });

/** Whether two validity states read the same. */
export const sameValidity = (left: ValidityState, right: ValidityState): boolean =>
  left._tag === "Current"
    ? right._tag === "Current"
    : right._tag === "Stale" && left.staleAt === right.staleAt;

/** A policy as the runtime follows it, its `staleAfter` in milliseconds. */
export type ValidityRule =
  | { readonly policy: "static" | "manual" }
  | { readonly policy: "timeBound"; readonly staleAfter: number };

export const staticValidity: ValidityRule = { policy: "static" };

/**
 * Reads a node's declared policy, `static` when it declares none. Throws a `TypeError` for a policy
 * that may go stale on a node without a refresh, which nothing could make current again, and a
 * `RangeError` for a `staleAfter` that is not a positive finite duration.
 */
export const validityRuleOf = (
  declared: ResultValidity | undefined,
  refreshes: boolean,
  where: string
): ValidityRule => {
  if (declared === undefined || declared.policy === "static") {
    return staticValidity;
  }
  if (!refreshes) {
    throw new TypeError(
      `frond: ${where} declares the ${declared.policy} result validity but no refresh, ` +
        "so nothing could make a stale value current"
    );
  }
  if (declared.policy === "manual") {
    return { policy: "manual" };
  }
  const staleAfter = Duration.fromInputUnsafe(declared.staleAfter);
  if (!(Duration.isFinite(staleAfter) && Duration.isPositive(staleAfter))) {
    throw new RangeError(
      `frond: ${where} declares a staleAfter that is not a positive finite duration`
    );
  }
  return { policy: "timeBound", staleAfter: Duration.toMillis(staleAfter) };
};
