// A channel carries values from whoever publishes them to whoever subscribes, inside one runtime:
// `const signOut = Frond.Channel.define<SignOutRequest>("session.signOut")`. The object `define`
// answers is the channel: two calls with the same name make two channels, and the name is for tools
// and messages only. The type parameter is what the channel carries, checked at both ends.
//
// A publish is synchronous and answers nothing: it hands the value to every subscriber the channel
// has at that moment and returns. It is never staged and never retracted, so when to publish is the
// author's call. A subscription is a `Stream`, consumed at an Effect boundary in a fiber of the
// subscriber's own: each one holds its own sliding queue, which drops its oldest value once full,
// and nothing published before it attached reaches it.
import type { Stream } from "effect";

/** A channel carrying values of type `A`. Its identity is the object; `name` is for tools. */
export interface Channel<A> {
  readonly name: string;
  /** The value type, checked both ways; it holds no value at runtime. */
  readonly "~frond/channel"?: (value: A) => A;
}

/** What a subscription takes beside its channel. */
export interface SubscribeOptions {
  /**
   * How many values the subscription holds before it drops its oldest: a whole number, at least 1.
   * The default is 1024.
   */
  readonly capacity?: number;
}

/** Hands `value` to every subscriber `channel` has now, and returns; nothing when it has none. */
export type Publish = <A>(channel: Channel<A>, value: NoInfer<A>) => void;

/**
 * The values published on `channel` while the subscription lasts. A body's subscription receives
 * from the call on, and ends with its owner; its stream is single-use, read by one run, and a run
 * that ends releases it. The host's receives while its stream runs, and each run is its own.
 */
export type Subscribe = <A>(channel: Channel<A>, options?: SubscribeOptions) => Stream.Stream<A>;

/** How many values a subscription holds when its options name no capacity. */
export const defaultCapacity = 1024;

/** Defines a channel carrying values of type `A`, named `name` for tools and messages. */
export const define = <A = never>(name: string): Channel<A> => Object.freeze({ name });
