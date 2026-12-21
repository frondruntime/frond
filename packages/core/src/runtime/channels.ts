// The channels of one runtime: which subscription queues each channel reaches, who owns each queue,
// and when a queue stops receiving and ends.
//
// A publish reads one flag and looks the channel up once; a channel with no subscriber costs
// nothing more. Each subscriber's queue slides: once full, a value accepted drops the oldest one.
// An offer schedules the waiting consumer on the queue's dispatcher, so no consumer runs on the
// publisher's stack.
//
// A subscription a body makes belongs to an owner: its incarnation, for an acquire, or its live
// run. Detaching an owner stops its queues receiving and is safe on a job's stack. Ending it also
// ends its queues, which resumes their consumers, so it runs only in a fiber of its own: each
// consumer drains what its queue accepted, then completes. A subscription the host makes registers
// when its stream runs and is released when that run ends. Publish is a no-op, and a new
// subscription empty, once the owner of the channels says they have stopped; `stop`, called then,
// ends every queue from a fiber of its own, and waits on no consumer.
import { type Cause, type Context, Effect, Queue, Stream } from "effect";
import {
  type Channel,
  defaultCapacity,
  type Publish,
  type Subscribe,
  type SubscribeOptions,
} from "../channel";

type Subscriber = Queue.Queue<unknown, Cause.Done>;

// A channel of any value type; the type parameter is checked where it is published and read.
type AnyChannel = object;

/** The subscriptions one incarnation or one live run made, released together. */
export interface Owner {
  readonly subscribers: Map<Subscriber, AnyChannel>;
  detached: boolean;
}

/** One runtime's channels; see the module comment. */
export interface Channels {
  readonly publish: Publish;
  /** The host's subscribe: it registers when its stream runs, released when that run ends. */
  readonly subscribe: Subscribe;
  /** A new owner, holding no subscription. */
  readonly owner: () => Owner;
  /**
   * The subscribe of a body owned by `owner`: it registers at the call, and once the owner is
   * detached it answers an empty stream.
   */
  readonly subscribeIn: (owner: Owner) => Subscribe;
  /** Stops `owner`'s queues receiving; safe on a job's stack. */
  readonly detach: (owner: Owner) => void;
  /** Detaches `owner` and ends its queues; only in a fiber of its own, never on a job's stack. */
  readonly end: (owner: Owner) => void;
  /** Whether a publish on `channel` now reaches a queue: false once stopped. */
  readonly has: (channel: AnyChannel) => boolean;
  /** Ends every queue from a fiber of its own, once `stopped` answers true. */
  readonly stop: () => void;
}

// The capacity a subscription holds: the default, or a whole number of at least 1 its options name.
const capacityOf = (options: SubscribeOptions | undefined): number => {
  const capacity = options?.capacity ?? defaultCapacity;
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new RangeError(`frond: a subscription's capacity is a whole number of at least 1`);
  }
  return capacity;
};

/**
 * Makes the channels of a runtime whose fibers run in `context`, stopped once `stopped` answers
 * true.
 */
export const makeChannels = (context: Context.Context<never>, stopped: () => boolean): Channels => {
  const registry = new Map<AnyChannel, Set<Subscriber>>();

  const publish: Publish = (channel, value) => {
    if (stopped()) {
      return;
    }
    const subscribers = registry.get(channel);
    if (subscribers === undefined) {
      return;
    }
    for (const subscriber of subscribers) {
      Queue.offerUnsafe(subscriber, value);
    }
  };

  // A new queue for `channel`, receiving from now on. Making a queue is synchronous, so the fiber
  // forked to make it has its exit when the fork returns. It is forked rather than run with
  // `runSyncWith`, which swaps in a scheduler of its own: a queue wakes its consumer on the
  // dispatcher of the fiber that made it, and that must be the runtime's, such as a test clock's.
  const attach = (channel: AnyChannel, capacity: number): Subscriber => {
    const made = Effect.runForkWith(context)(
      Queue.sliding<unknown, Cause.Done>(capacity)
    ).pollUnsafe();
    if (made === undefined || made._tag === "Failure") {
      throw new Error("frond: a subscription's queue was not made synchronously");
    }
    const subscriber = made.value;
    const subscribers = registry.get(channel) ?? new Set<Subscriber>();
    registry.set(channel, subscribers.add(subscriber));
    return subscriber;
  };

  // Stops `subscriber` receiving from `channel`.
  const remove = (channel: AnyChannel, subscriber: Subscriber): void => {
    const subscribers = registry.get(channel);
    if (subscribers === undefined) {
      return;
    }
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      registry.delete(channel);
    }
  };

  // Stops `subscriber` receiving and ends it, which resumes its consumer: never on a job's stack.
  const release = (channel: AnyChannel, subscriber: Subscriber): void => {
    remove(channel, subscriber);
    Queue.endUnsafe(subscriber);
  };

  // The stream of one queue. The channel's type parameter is what `publish` checked each value
  // offered to the queue against.
  const streamOf = <A>(subscriber: Subscriber): Stream.Stream<A> =>
    Stream.fromQueue(subscriber as Queue.Queue<A, Cause.Done>);

  const subscribe: Subscribe = <A>(channel: Channel<A>, options?: SubscribeOptions) => {
    const capacity = capacityOf(options);
    return Stream.unwrap(
      Effect.map(
        Effect.acquireRelease(
          Effect.sync(() => (stopped() ? undefined : attach(channel, capacity))),
          (subscriber) =>
            Effect.sync(() => {
              if (subscriber !== undefined) {
                release(channel, subscriber);
              }
            })
        ),
        (subscriber) => (subscriber === undefined ? Stream.empty : streamOf<A>(subscriber))
      )
    );
  };

  const owner = (): Owner => ({ subscribers: new Map(), detached: false });

  const subscribeIn =
    (owned: Owner): Subscribe =>
    <A>(channel: Channel<A>, options?: SubscribeOptions) => {
      const capacity = capacityOf(options);
      if (stopped() || owned.detached) {
        return Stream.empty;
      }
      const subscriber = attach(channel, capacity);
      owned.subscribers.set(subscriber, channel);
      // A run that ends before its owner does releases the queue it read.
      return Stream.ensuring(
        streamOf<A>(subscriber),
        Effect.sync(() => {
          owned.subscribers.delete(subscriber);
          release(channel, subscriber);
        })
      );
    };

  const detach = (owned: Owner): void => {
    owned.detached = true;
    for (const [subscriber, channel] of owned.subscribers) {
      remove(channel, subscriber);
    }
  };

  const end = (owned: Owner): void => {
    detach(owned);
    for (const subscriber of owned.subscribers.keys()) {
      Queue.endUnsafe(subscriber);
    }
    owned.subscribers.clear();
  };

  const stop = (): void => {
    const subscribers = Array.from(registry.values(), (each) => Array.from(each)).flat();
    registry.clear();
    Effect.runForkWith(context)(
      Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => {
          for (const subscriber of subscribers) {
            Queue.endUnsafe(subscriber);
          }
        })
      )
    );
  };

  // The registry is cleared on stop and drops a channel with its last queue, so one lookup answers.
  const has = (channel: AnyChannel): boolean => registry.has(channel);

  return { publish, subscribe, owner, subscribeIn, detach, end, has, stop };
};
