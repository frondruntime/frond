// Printed by docs/public/nodes/dependencies.md.
import { Frond } from "@frondruntime/core";
import { Box, Computed } from "@frondruntime/sorus";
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
          context.update((read, write) => {
            const posts = read(context.result.$posts);
            write(context.result.$posts, [...posts, { id: posts.length + 1, ...input }]);
          });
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

export { Session } from "./session";
export { Channel, Directory, Thread };
