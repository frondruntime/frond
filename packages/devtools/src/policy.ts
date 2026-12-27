// How much of an app's values crosses to the hub, and the one place that decides it. The app sets a
// ceiling at attach, which every `Hello` carries; a hub may ask for a policy with each request, and
// the app answers with the lesser of the request and its ceiling, never more. Only `full` exists
// now: values cross as `encode` writes them. A later policy that says less, such as one that sends
// only each value's shape, joins `ValuePolicy` and the rank below, and `encodeAt` gains its case.
import { type Encoded, type EncodeOptions, encode, encodeSources } from "./encoder";
import type { ValuePolicy } from "./protocol";

// Increasing disclosure: the clamp depends on this order alone.
const rank: Readonly<Record<ValuePolicy, number>> = { full: 0 };

/** The policy an answer is encoded at: the request, unless it asks for more than the ceiling. */
export const resolvePolicy = (requested: ValuePolicy, ceiling: ValuePolicy): ValuePolicy =>
  rank[requested] <= rank[ceiling] ? requested : ceiling;

/** Encodes `value` at `policy`. Never throws, as `encode` does not. */
export const encodeAt = (policy: ValuePolicy, value: unknown, options: EncodeOptions): Encoded => {
  switch (policy) {
    case "full":
      return encode(value, options);
  }
};

/** Encodes `value` at `policy`, each Sorus source in it with what Sorus knows of it. */
export const encodeSourcesAt = (
  policy: ValuePolicy,
  value: unknown,
  options: EncodeOptions
): Encoded => {
  switch (policy) {
    case "full":
      return encodeSources(value, options);
  }
};
