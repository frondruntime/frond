// The waiters on a cell, in the order they came, as a list each demand extends by one link. An
// append makes a new list and leaves the one it extends as it was, so a step stays pure and a
// demand costs the same however many already wait; the order is rebuilt once, when they answer.

/** The waiters, newest last; `size` counts them. */
export type Waiters = { readonly size: 0 } | WaiterLink;

interface WaiterLink {
  readonly size: number;
  readonly last: number;
  readonly before: Waiters;
}

export const noWaiters: Waiters = Object.freeze({ size: 0 });

/** `waiters` with `id` after them. */
export const withWaiter = (waiters: Waiters, id: number): Waiters => ({
  size: waiters.size + 1,
  last: id,
  before: waiters,
});

/** The waiters `ids` name, in that order. */
export const waitersOf = (...ids: ReadonlyArray<number>): Waiters =>
  ids.reduce(withWaiter, noWaiters);

/** The waiters' ids in the order they came. */
export const idsOf = (waiters: Waiters): ReadonlyArray<number> => {
  const ids = new Array<number>(waiters.size);
  let link = waiters;
  for (let index = waiters.size - 1; "last" in link; index -= 1) {
    ids[index] = link.last;
    link = link.before;
  }
  return ids;
};

export const hasWaiter = (waiters: Waiters, id: number): boolean => {
  for (let link = waiters; "last" in link; link = link.before) {
    if (link.last === id) {
      return true;
    }
  }
  return false;
};

/** `waiters` without `id`, the others in their order. */
export const withoutWaiter = (waiters: Waiters, id: number): Waiters =>
  idsOf(waiters).reduce<Waiters>(
    (kept, each) => (each === id ? kept : withWaiter(kept, each)),
    noWaiters
  );
