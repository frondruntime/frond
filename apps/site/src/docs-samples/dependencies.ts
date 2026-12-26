// Printed by docs/public/nodes/dependencies.md.
import { Frond } from "@frondruntime/core";
import { Box, Computed, Model, type Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { Transport } from "./cleanup";

// #region directory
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

// #endregion

// #region keyed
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

// #endregion

// #region model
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

// #endregion

export { Session } from "./session";
export { Cart, Channel, Directory, Formats, Thread };
