# Dependencies

<!-- Generated in the Frond repository (github.com/frondruntime/frond) by scripts/skills/build.ts; a change goes there, not in this file. -->
From docs/public/nodes/dependencies.md.

Sections: Example, Rules, Answers, See also.

## Example

`Session` is the signed-in account: it reads the name the host keeps in `Names`, fails `SignedOut` while there is none, and holds a sealed token. `Transport` ([Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime)) declares `Session` and opens a socket with its token. `Directory` declares `Transport` and loads the room list over it, through a helper typed by `Frond.ViewOf`.

```ts
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";

// Where the host keeps the name the person signed in with. It has no default a body could use, so
// the default throws and the host provides it around `Frond.Runtime.start`.
interface NameStore {
  readonly load: () => string | undefined;
  readonly save: (name: string) => void;
  readonly clear: () => void;
}

const Names = Context.Reference<NameStore>("app/Names", {
  defaultValue: () => {
    throw new Error("app/Names is not provided: provide it around Frond.Runtime.start");
  },
});

/** No name is kept, so nobody is signed in: the screen shows the sign-in form. */
class SignedOut extends Frond.Failure.Tagged("SignedOut")({
  recovery: "retry",
  report: "expected",
}) {}

class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const name = (yield* Names).load();
        if (name === undefined) {
          return yield* new SignedOut();
        }
        return yield* Effect.succeed({ token: Frond.Sensitive.seal(`token-${name}`) });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

```ts
import { Frond } from "@frondruntime/core";
import { Context, Effect } from "effect";
import { Session } from "./session";

interface Socket {
  readonly rooms: () => ReadonlyArray<string>;
  readonly close: () => void;
}

// How the app opens a socket. The host and each test provide it; the default names what is missing.
const OpenSocket = Context.Reference<(token: string) => Socket>("app/OpenSocket", {
  defaultValue: () => {
    throw new Error("app/OpenSocket is not provided: provide it around Frond.Runtime.start");
  },
});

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
        const open = yield* OpenSocket;
        const token = Frond.Sensitive.unseal(context.dependencies.session.result.token);
        return yield* Effect.acquireRelease(
          Effect.sync(() => open(token)),
          (socket) => Effect.sync(() => socket.close())
        );
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

```ts
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Transport } from "./cleanup";

// A helper a dependent's acquire, refresh, and operations can share takes the view by its class.
const roomsOf = (transport: Frond.ViewOf<typeof Transport>) => transport.result.rooms();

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
        const rooms = roomsOf(context.dependencies.transport);
        return yield* Effect.succeed({ $rooms: Box.make(context.realm, rooms) });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

Evicting `Session` closes `Transport` and `Directory` with it. The next read of `Directory` builds all three again.

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Source } from "@frondruntime/sorus";
import { Effect } from "effect";
import { OpenSocket } from "./cleanup";
import { Directory, Session } from "./dependencies";
import { memoryNames, Names } from "./session";

test("evicting the session takes the transport and the directory with it", () => {
  const lifetime: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const directory = runtime.handle(Directory);
        const original = yield* directory.read;
        expect(Source.peek(original.result.$rooms)).toEqual(["lobby", "garden"]);
        expect(lifetime).toEqual(["opened"]);

        yield* runtime.handle(Session).evict;

        const reloaded = yield* directory.read;
        expect(reloaded).not.toBe(original);
        expect(lifetime).toEqual(["opened", "closed", "opened"]);
      } finally {
        yield* runtime.stop;
      }
    }).pipe(
      Effect.provideService(OpenSocket, () => {
        lifetime.push("opened");
        return {
          rooms: () => ["lobby", "garden"],
          close: () => void lifetime.push("closed"),
        };
      }),
      Effect.provideService(Names, memoryNames("ada"))
    )
  );
});
```

A keyed node builds its dependency's key from its own. `Thread` is keyed by channel and post, reads the `Channel` of its channel, derives its replies from the channel's box, and replies through the channel's `post` operation.

```ts
import { Frond } from "@frondruntime/core";
import { Box, Computed } from "@frondruntime/sorus";
import { Effect } from "effect";

interface Post {
  readonly id: number;
  readonly text: string;
  readonly replyTo: number | null;
}

class Channel extends Frond.Node(
  {
    name: "Channel",
    key: Frond.Key.structure<{ readonly channelId: string }>(),
    result: Frond.Result.type<{ title: string; $posts: Box<ReadonlyArray<Post>> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed({
          title: `#${context.key.channelId}`,
          $posts: Box.make(context.realm, [] as ReadonlyArray<Post>),
        });
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      post: Frond.Operation(
        function* (context, input: { readonly text: string; readonly replyTo: number | null }) {
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (read, write) => {
              const posts = read(context.result.$posts);
              write(context.result.$posts, [...posts, { id: posts.length + 1, ...input }]);
            })
          );
          return yield* Effect.void;
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}

class Thread extends Frond.Node(
  {
    name: "Thread",
    key: Frond.Key.structure<{ readonly channelId: string; readonly postId: number }>(),
    result: Frond.Result.type<{ $replies: Computed<ReadonlyArray<Post>> }>(),
    // The channel's key is read from the thread's own key.
    dependencies: Frond.Dependencies((key) => ({
      channel: Frond.Dependency.on(Channel, { channelId: key.channelId }),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { $posts } = context.dependencies.channel.result;
        const { postId } = context.key;
        // Derived from the channel's box, so a post to the channel shows here at once.
        return yield* Effect.succeed({
          $replies: Computed.make(context.realm, (read) =>
            read($posts).filter((post) => post.replyTo === postId)
          ),
        });
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      reply: Frond.Operation(
        function* (context, text: string) {
          yield* context.dependencies.channel.operations.post({
            text,
            replyTo: context.key.postId,
          });
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {}
```

```ts
import { expect, test } from "bun:test";
import { Testing } from "@frondruntime/core/testing";
import { Source } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Channel, Thread } from "./dependencies";

test("a thread replies through its channel and shows the reply from the channel's box", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();

      try {
        const channel = runtime.handle(Channel, { channelId: "general" });
        yield* channel.operations.post({ text: "lunch?", replyTo: null });
        const thread = runtime.handle(Thread, { channelId: "general", postId: 1 });
        const { result } = yield* thread.read;

        yield* thread.operations.reply("yes");
        expect(Source.peek(result.$replies).map((post) => post.text)).toEqual(["yes"]);

        // Every thread of the channel reads the same channel instance.
        yield* runtime.handle(Thread, { channelId: "general", postId: 2 }).read;
        expect(runtime.inspect().filter((entry) => entry.node === "Channel")).toHaveLength(1);
      } finally {
        yield* runtime.stop;
      }
    })
  ));
```

A Sorus model that needs what another node answers, such as a formatter or translations, takes it from the dependencies of the node that builds it. `Cart` declares `Formats` and hands its result to `Price`, so an evict of `Formats` ends `Cart` and the model together.

```ts
import { Frond } from "@frondruntime/core";
import { Computed, Model, type Realm } from "@frondruntime/sorus";
import { Effect } from "effect";

class Formats extends Frond.Node(
  {
    name: "Formats",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ money: (cents: number) => string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed({ money: (cents: number) => (cents / 100).toFixed(2) });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

class Price extends Model.Class {
  readonly $label: Computed<string>;

  constructor(realm: Realm, cents: number, formats: Frond.ViewOf<typeof Formats>["result"]) {
    super(realm);
    this.$label = Computed.make(realm, () => formats.money(cents));
  }
}

class Cart extends Frond.Node(
  {
    name: "Cart",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ total: Price }>(),
    // The model holds what Formats answered, so the node that builds it depends on Formats.
    dependencies: Frond.Dependencies(() => ({ formats: Frond.Dependency.on(Formats) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { result } = context.dependencies.formats;
        return yield* Effect.succeed({ total: new Price(context.realm, 1250, result) });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
```

## Rules

- Evicting a dependency evicts its dependents, so no dependent needs an evict of its own. A call through a view after that answers `Interrupted` with reason `Evicted`, because a view is pinned to the incarnation it was read from.
- A dependency that fails or dies fails its dependent with `DependencyFailed`, and the dependent's body does not run. Handle that tag where the dependent is read.
- Derive from a dependency's boxes with a Sorus computed made in the acquire, never a copy, so the dependent follows every write the dependency lands.
- A node that builds a model around another node's result, as a constructor argument or a `Model.context` field, declares that node as a dependency and reads it from `context.dependencies`. A refresh keeps the same result object and writes its boxes, so the model stays; an evict ends the owner with its models.
- The dependency links the node that declares it, not an object made there. A model handed to a node without that dependency, for example as an operation input, keeps the old instance after an evict.
- A call through a view's `operations` runs in the dependency's lane, queued with the dependency's own calls, so a reply never overtakes a post.
- Read dependencies only from your own node's `context` or `this`. `dependencies` is a protected member of the node class, so reading another node's, as `view.node.dependencies` or through `handle.read`'s instance, is a compile error: it would tie the reader to how that node is built. Code that reaches it past the type check gets a `TypeError` from a replaced node ([Testing](https://frondruntime.dev/docs/tools/testing)).
- A node may read another key of its own class. A path that meets the same class and key again is a `DependencyCycle`, a defect raised before any body runs.

## Answers

| Call | Answers |
| --- | --- |
| `dependencies: Frond.Dependencies((key) => record)` | Names the nodes an acquire reads, each under a name. `context.dependencies` holds those names and no others; any other is a compile error. |
| `Frond.Dependency.on(Node, key?)` | Names one dependency. A keyed node takes its key, built from the dependent's own; a node without a key takes none. A bare class, a key left out, or a key for a node without one is a compile error. |
| `DependencyView` | One dependency as its dependent sees it: `result`, `operations`, `params`, `validity`, and `refresh` when the dependency declares one. |
| `DependencyViews` | The views of a record of dependencies, by the names declared. |
| `Frond.ViewOf<typeof Node>` | The view of one dependency on `Node`, the type of a helper that an acquire, a refresh, and an operation share. |
| `DependencyFailed` | Carries the failed dependency's node name in `dependency` and its failure or defect in `failure`. |
| `DependencyCycle` | A defect. `path` lists node names from the first repeat back to itself. |

## See also

- [Failures](https://frondruntime.dev/docs/failures/failures): retrying a dependent restarts its failed dependencies
- [Lifetime and cleanup](https://frondruntime.dev/docs/failures/lifetime): `Transport`, which closes with `Session`
- [Nodes and handles](nodes.md): evict and the next read
