// The samples the landing page's sections print, one region each. The site's type check compiles
// this file, so the page prints code that compiles. The undeclared region keeps the error it shows
// as a `@ts-expect-error` line, which the page drops, and a `// ^^^ error TS…` line under it: the
// message the type check reports once that line is removed, which the page prints in red. The
// app's own clients are small stand-ins in `clients.ts`, so the demo runs in `demoRuns.ts` run
// these same classes on a test runtime. Importing this file starts nothing.
import { Frond } from "@frondruntime/core";
import {
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  Protocol,
} from "@frondruntime/devtools";
import { FrondProvider, handleOf, useHandle, useNode, useNodes } from "@frondruntime/react";
import { Box, Computed, Realm } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Data, Effect, Schedule } from "effect";
import { Activity, Suspense, useActionState, useState, useTransition } from "react";
import { fetchQuote, Names, openTransport, type Socket, signIn } from "./clients";

/** No name is kept, so nobody is signed in. */
class SignedOut extends Data.TaggedError("SignedOut") {}

// #region signOutNodes
// #region session
class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ userId: string; token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const name = (yield* Names).load();
        if (name === undefined) {
          return yield* new SignedOut();
        }
        const account = yield* signIn(name);
        return { userId: account.userId, token: Frond.Sensitive.seal(account.token) };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
// #endregion

// #region transport
class Transport extends Frond.Node(
  {
    name: "Transport",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<Socket>(),
    dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const token = Frond.Sensitive.unseal(context.dependencies.session.result.token);
        return yield* Effect.acquireRelease(openTransport(token), (transport) =>
          Effect.sync(() => transport.close())
        );
      },
      { timeout: "5 seconds" }
    ),
  }
) {}
// #endregion

// #region directory
class Directory extends Frond.Node(
  {
    name: "Directory",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $rooms: Box<ReadonlyArray<string>> }>(),
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const rooms = yield* context.dependencies.transport.result.rooms;
        return { $rooms: Box.make(context.realm, rooms) };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
// #endregion
// #endregion

// #region signOut
const SignOut = Frond.Workflow.define({
  name: "SignOut",
  program: (runtime) =>
    Effect.gen(function* () {
      (yield* Names).clear();
      // What reads Session ends with it, the socket included.
      yield* runtime.handle(Session).evict;
    }),
  // The name is gone either way; end the session even when the evict did not land.
  recover: (_cause, runtime) => runtime.handle(Session).evict,
});
// #endregion

// #region join
class Room extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ title: string; $joined: Box<boolean>; $viewers: Box<number> }>(),
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const room = yield* context.dependencies.transport.result.room;
        return {
          title: room.title,
          $joined: Box.make(context.realm, false),
          $viewers: Box.make(context.realm, 0),
        };
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      join: Frond.Operation(
        function* (context) {
          const { viewers } = yield* context.dependencies.transport.result.join;
          // Both writes land in one update, or neither does.
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) => {
              write(context.result.$joined, true);
              write(context.result.$viewers, viewers);
            })
          );
        },
        // A second call while the first is in flight joins it: one request.
        { timeout: "5 seconds", admission: "join" }
      ),
    },
    // Starts once the room is Ready, and ends with it: evict the room, or the transport under it,
    // and the socket listener is removed.
    live: Frond.Live(function* (context) {
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          context.dependencies.transport.result.onViewers((count) =>
            context.update((_read, write) => {
              write(context.result.$viewers, count);
            })
          )
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      );
    }),
  }
) {}
// #endregion

// #region reactive
// Room's $viewers is a Sorus box like any other: no node is needed to derive from it or watch it.
const watchCrowd = (realm: Realm, $viewers: Box<number>) => {
  // Recomputed when $viewers changes; its value changes only when it crosses 100.
  const $busy = Computed.make(realm, (read) => read($viewers) > 100);
  // Runs when $busy changes: not when it starts, not for 12 viewers becoming 13.
  const stop = Realm.watch(
    realm,
    (read) => read($busy),
    (now) => {
      console.info(now ? "The room is busy." : "The room calmed down.");
    }
  );
  return { $busy, stop };
};

const Badge = ({ $busy }: { readonly $busy: Computed<boolean> }) =>
  // Renders again when $busy changes, not on every new viewer.
  useValue($busy) ? <span>Busy room</span> : null;
// #endregion

// #region undeclared
class Presence extends Frond.Node(
  {
    name: "Presence",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ self: string; viewers: readonly string[] }>(),
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        // @ts-expect-error Presence declares no dependency named session.
        const self = context.dependencies.session.result.userId;
        //                                ^^^^^^^ error TS2339: Property 'session' does not exist on type 'DependencyViews<{ transport: KeyedDependency<typeof Transport>; }>'.
        const viewers = yield* context.dependencies.transport.result.viewers;
        return { self, viewers };
      },
      { timeout: "5 seconds" }
    ),
  }
) {}
// #endregion

// #region failures
class Chat extends Frond.Node(
  {
    name: "Chat",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $sent: Box<readonly string[]> }>(),
    // Posts over the transport, and ends with the room it posts in.
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      room: Frond.Dependency.on(Room),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({ $sent: Box.make<ReadonlyArray<string>>(context.realm, []) });
      },
      { timeout: "5 seconds" }
    ),
    operations: {
      send: Frond.Operation(
        function* (context, text: string) {
          // An error Chat does not own, classified where it is met.
          yield* Frond.Failure.classify(context.dependencies.transport.result.post(text), {
            Undelivered: { recovery: "retry", report: "report", fields: ["status"] },
          });
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              write(context.result.$sent, [...read(context.result.$sent), text]);
            })
          );
        },
        { timeout: "10 seconds", admission: "queue" }
      ),
    },
  }
) {}
// #endregion

// #region live
// #region ticker
class Ticker extends Frond.Node(
  {
    name: "Ticker",
    key: Frond.Key.structure<{ readonly symbol: string }>(),
    result: Frond.Result.type<{ $price: Box<number> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const quote = yield* fetchQuote(context.key.symbol);
        return { $price: Box.make(context.realm, quote.price) };
      },
      { timeout: "5 seconds" }
    ),
    // Starts once the ticker is Ready, and ends with its incarnation: an evict stops the poll.
    live: Frond.Live(function* (context) {
      yield* fetchQuote(context.key.symbol).pipe(
        Effect.tap((quote) =>
          Effect.sync(() => {
            context.update((_read, write) => {
              write(context.result.$price, quote.price);
            });
          })
        ),
        Effect.ignore,
        Effect.repeat(Schedule.spaced("1 second"))
      );
    }),
  }
) {}
// #endregion

const Price = ({ symbol }: { readonly symbol: string }) => {
  const ticker = useNode(Ticker, { symbol });
  return <span>{useValue(ticker.result.$price).toFixed(2)}</span>;
};
// #endregion

// #region node
class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.structure<{ readonly userId: string }>(),
    result: Frond.Result.type<{ $name: Box<string> }>(),
    // `Transport`, the socket node: the profile loads over it, and ends when a sign-out closes it.
    dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const profile = yield* context.dependencies.transport.result
          .profile(context.key.userId)
          .pipe(Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 3 }));
        return { $name: Box.make(context.realm, profile.name) };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
// #endregion

// #region component
const Greeting = ({ userId }: { readonly userId: string }) => {
  const profile = useNode(Profile, { userId });
  return <h1>Hello, {useValue(profile.result.$name)}</h1>;
};

// #endregion

// #region app
const startRuntime = () =>
  Effect.runPromise(Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "5 seconds" }));

const App = ({ runtime }: { readonly runtime: Frond.Runtime }) => (
  <FrondProvider runtime={runtime}>
    <Suspense fallback={<p>Loading</p>}>
      <Greeting userId="ada" />
    </Suspense>
  </FrondProvider>
);
// #endregion

// #region retry
// Any error boundary's fallback: the error a hook threw carries its node's handle.
const Retry = ({ error }: { readonly error: unknown }) => {
  const handle = handleOf(error);
  if (handle === undefined) return <p>The runtime stopped.</p>;
  return (
    <button type="button" onClick={() => void Frond.runEffect(handle.retry)}>
      Retry
    </button>
  );
};
// #endregion

// #region sideBySide
const Header = ({ userId, symbol }: { readonly userId: string; readonly symbol: string }) => {
  // Both acquires start in this render; it suspends once, until both are Ready.
  const { profile, ticker } = useNodes({
    profile: [Profile, { userId }],
    ticker: [Ticker, { symbol }],
  });
  const name = useValue(profile.result.$name);
  const price = useValue(ticker.result.$price);
  return (
    <p>
      {name} · {symbol} {price.toFixed(2)}
    </p>
  );
};
// #endregion

// #region concurrent
const Watchlist = ({ symbols }: { readonly symbols: ReadonlyArray<string> }) => {
  const [symbol, setSymbol] = useState("ACME");
  const [pending, startTransition] = useTransition();
  return (
    <section aria-busy={pending}>
      {symbols.map((next) => (
        <button key={next} type="button" onClick={() => startTransition(() => setSymbol(next))}>
          {next}
        </button>
      ))}
      {/* The old price stays up while the new symbol's ticker acquires. */}
      <Price symbol={symbol} />
    </section>
  );
};

// Hidden, it still renders: the profile acquires before the tab opens.
const ProfileTab = ({ open }: { readonly open: boolean }) => (
  <Activity mode={open ? "visible" : "hidden"}>
    <Greeting userId="ada" />
  </Activity>
);
// #endregion

// #region action
const Composer = () => {
  // A handle acts on the node; it neither suspends nor renders again when the node changes.
  const chat = useHandle(Chat);
  const [problem, send, sending] = useActionState(async (_previous: string, form: FormData) => {
    const outcome = await Frond.runEffect(chat.operations.send(String(form.get("text"))));
    return outcome._tag === "Success" ? "" : outcome._tag;
  }, "");
  return (
    <form action={send}>
      <input name="text" />
      <button type="submit" disabled={sending}>
        Send
      </button>
      <p>{problem}</p>
    </form>
  );
};
// #endregion

// #region attach
const attachDevtools = (runtime: Frond.Runtime, realm: Realm) =>
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "chat",
    realm,
    // The hub's write tools may act on these classes, and on no other.
    actions: { nodes: [Room, Chat] },
  });

// #endregion

export {
  App,
  attachDevtools,
  Badge,
  Chat,
  Composer,
  Directory,
  Greeting,
  Header,
  Presence,
  Price,
  Profile,
  ProfileTab,
  Retry,
  Room,
  Session,
  SignOut,
  startRuntime,
  Ticker,
  Transport,
  Watchlist,
  watchCrowd,
};
