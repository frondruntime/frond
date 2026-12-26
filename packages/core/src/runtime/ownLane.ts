// A node's lane runs one job at a time: its acquire, a refresh, or an operation. A body on the lane
// that awaits a call or a refresh of its own node waits for a job queued behind itself, which never
// starts, so it would wait for good. Each such wait is refused as it is made, as a defect that names
// the body and what it awaited. The body's fiber carries the instance it runs on, and every way to
// call or refresh a node checks it: an instance's own calls, which `context.self` and a dependency's
// view reach, and a handle's. A live body runs beside the lane and carries nothing, so it may call
// its node. A fiber a body forks carries the instance too, so it is refused as well, even one that
// outlives the body and so would not wait for good: telling the two apart costs more than the
// refusal of a call that belongs outside the body anyway.
import { Context, Effect } from "effect";
import type { Request } from "./request";

export interface OnLane {
  /** The instance whose lane runs the body. */
  readonly instance: object;
  /** The node's name and the body's, for the defect. */
  readonly body: string;
}

const OnLaneBody = Context.Reference<OnLane | undefined>("frond/on-lane", {
  defaultValue: () => undefined,
});

/** The body on whose lane the current fiber runs, if any. */
export const currentLane: Effect.Effect<OnLane | undefined> = Effect.service(OnLaneBody);

/** `effect`, a body on the lane of `instance`, named `body` in a refusal. */
export const onLane = <A, E, R>(
  instance: object,
  body: string,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => Effect.provideService(effect, OnLaneBody, { instance, body });

const refusal = (inside: OnLane, awaited: string): Error =>
  new Error(
    `frond: ${inside.body} awaited ${awaited} on its own lane, which runs one job at a time and ` +
      "would start it only once the body ended; call it from outside the body, or run its logic " +
      "in the body itself"
  );

/** `effect`, which awaits `awaited` on the lane of `instance`, refused when made on that lane. */
export const offOwnLane = <A, E>(
  instance: object | undefined,
  awaited: string,
  effect: Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.flatMap(currentLane, (inside) =>
    inside !== undefined && inside.instance === instance
      ? Effect.die(refusal(inside, awaited))
      : effect
  );

/**
 * The request `request` makes of an instance a handle resolves when it runs, refused when that
 * instance's lane runs the body making it. `inside` is read where the request is made.
 */
export const offOwnLaneRequest =
  <I extends object, X>(awaited: string, request: (instance: I) => Request<X>) =>
  (inside: OnLane | undefined) =>
  (instance: I): Request<X> =>
    inside !== undefined && inside.instance === instance
      ? (resume) => {
          resume(Effect.die(refusal(inside, awaited)));
          return undefined;
        }
      : request(instance);
