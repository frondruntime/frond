// A fixed-size buffer of the newest values: once full, each push drops the oldest. It counts what
// it lost, both what it dropped itself and what its writer reports was lost before it arrived, and
// it is read whole, oldest first, as often as a reader likes, since a read takes nothing out.

/** The newest values pushed into it; see the module comment. */
export interface Ring<A> {
  /** How many values it holds at most. */
  readonly capacity: number;
  /** Adds a value, dropping the oldest when it is full. */
  readonly push: (value: A) => void;
  /** Adds `count` to the values lost, for what was lost before it reached the ring. */
  readonly lose: (count: number) => void;
  /** The values it holds, oldest first: a copy, so a later push leaves it as it was. */
  readonly read: () => ReadonlyArray<A>;
  /** How many values it holds now. */
  readonly fill: () => number;
  /** How many values were lost: dropped by a full ring, or reported lost through `lose`. */
  readonly dropped: () => number;
}

/** A ring of `capacity` values, a whole number of at least 1. */
export const makeRing = <A>(capacity: number): Ring<A> => {
  const slots: Array<A> = [];
  // The slot the oldest value sits in once the ring is full; 0 until then.
  let start = 0;
  let dropped = 0;
  return {
    capacity,
    push: (value) => {
      if (slots.length < capacity) {
        slots.push(value);
        return;
      }
      slots[start] = value;
      start = (start + 1) % capacity;
      dropped += 1;
    },
    lose: (count) => {
      dropped += count;
    },
    read: () => [...slots.slice(start), ...slots.slice(0, start)],
    fill: () => slots.length,
    dropped: () => dropped,
  };
};
