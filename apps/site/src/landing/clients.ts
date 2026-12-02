// The app's own clients, as the samples in `sections.tsx` and `effect.tsx` import them: a session
// sign-in, the name store, a price quote, and the socket every other request goes over. No page prints
// this file. Each client is a small stand-in that answers after a delay on Effect's clock,
// so the demo runs in `demoRuns.ts` can hold a call in flight under a test clock.
import { Clock, Context, Data, Effect } from "effect";

export interface Account {
  readonly userId: string;
  readonly token: string;
}

export interface Quote {
  readonly symbol: string;
  readonly price: number;
}

/** The chat service refused a message; `status` is its response status. */
export class Undelivered extends Data.TaggedError("Undelivered")<{ readonly status: number }> {}

/** The profile service could not be reached. */
export class Offline extends Data.TaggedError("Offline")<Record<never, never>> {}

/** How long each client takes to answer. */
export const clientDelay = "100 millis";

const answer = <A>(value: A): Effect.Effect<A> => Effect.as(Effect.sleep(clientDelay), value);

/** Signs in with `name`, before any socket is open. */
export const signIn = (name: string): Effect.Effect<Account> =>
  answer({ userId: name, token: "stand-in-token" });

/** Where the name the person signed in with is kept between visits. */
export interface NameStore {
  readonly load: () => string | undefined;
  readonly save: (name: string) => void;
  readonly clear: () => void;
}

/** A store that keeps the name in memory, for a test or a demo run: one per runtime. */
export const memoryNames = (initial?: string): NameStore => {
  let name = initial;
  return {
    load: () => name,
    save: (next) => {
      name = next;
    },
    clear: () => {
      name = undefined;
    },
  };
};

const key = "app.name";

// The browser's storage, as the playground keeps it. The default holds no state of its own, since
// every runtime in the process shares it; a test provides a `memoryNames` store per runtime.
export const Names = Context.Reference<NameStore>("app/Names", {
  defaultValue: () => ({
    load: () => globalThis.localStorage?.getItem(key) ?? undefined,
    save: (name) => globalThis.localStorage?.setItem(key, name),
    clear: () => globalThis.localStorage?.removeItem(key),
  }),
});

/**
 * An open socket: the app's one way to the chat server, as `Transport`'s result. The stand-in
 * pushes nothing, so a viewer listener it is handed is never called.
 */
export interface Socket {
  readonly close: () => void;
  /** Calls `listener` with each viewer count the server pushes, until the returned unsubscribe. */
  readonly onViewers: (listener: (count: number) => void) => () => void;
  readonly rooms: Effect.Effect<ReadonlyArray<string>>;
  readonly room: Effect.Effect<{ readonly title: string }>;
  readonly join: Effect.Effect<{ readonly viewers: number }>;
  readonly viewers: Effect.Effect<ReadonlyArray<string>>;
  readonly post: (text: string) => Effect.Effect<void, Undelivered>;
  readonly profile: (userId: string) => Effect.Effect<{ readonly name: string }, Offline>;
}

export const fetchRooms: Effect.Effect<ReadonlyArray<string>> = answer(["lobby", "launch"]);

export const fetchRoom: Effect.Effect<{ readonly title: string }> = answer({ title: "Launch day" });

export const joinRoom: Effect.Effect<{ readonly viewers: number }> = answer({ viewers: 12 });

export const fetchViewers: Effect.Effect<ReadonlyArray<string>> = answer(["ann", "ben"]);

/** Refuses an empty message, so a demo run can show one failure. */
export const postMessage = (text: string): Effect.Effect<void, Undelivered> =>
  Effect.andThen(
    Effect.sleep(clientDelay),
    text === "" ? Effect.fail(new Undelivered({ status: 503 })) : Effect.void
  );

export const fetchProfile = (userId: string): Effect.Effect<{ readonly name: string }, Offline> =>
  answer({ name: userId });

// Each symbol's price swings a little around its own level as the clock moves, so a live poll
// writes a new price; the same clock time answers the same price, so a run on the test clock
// answers the same prices every time.
const priceLevel: Readonly<Record<string, number>> = { ACME: 112, GLOBEX: 48, INITECH: 23 };

const priceAt = (symbol: string, millis: number): number => {
  const level = priceLevel[symbol] ?? 100;
  return Math.round(level * (1 + 0.02 * Math.sin(millis / 1900 + level)) * 100) / 100;
};

export const fetchQuote = (symbol: string): Effect.Effect<Quote> =>
  Effect.andThen(
    Effect.sleep(clientDelay),
    Effect.map(Clock.currentTimeMillis, (millis) => ({ symbol, price: priceAt(symbol, millis) }))
  );

export const openTransport = (_token: string): Effect.Effect<Socket> =>
  answer({
    close: () => undefined,
    onViewers: () => () => undefined,
    rooms: fetchRooms,
    room: fetchRoom,
    join: joinRoom,
    viewers: fetchViewers,
    post: postMessage,
    profile: fetchProfile,
  });
