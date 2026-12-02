// The chat server's own state: rooms, messages, people, and a bot that keeps a room busy. It runs in
// this process, in memory, and answers each request after the latency the control panel sets,
// failing a share of them as an outage would. Nothing in the app knows any of this.
import { Context, Effect, Layer, PubSub, Random, Ref, Schedule, Stream } from "effect";
import {
  type Message,
  Refused,
  type RoomDetail,
  type RoomEvent,
  type RoomSummary,
} from "../src/protocol/chat";

/** How the server misbehaves: how long each request waits, and the share of them that fail. */
export interface Knobs {
  readonly latencyMs: number;
  readonly failureRate: number;
}

interface Room {
  readonly roomId: string;
  readonly title: string;
  members: number;
  readonly messages: Array<Message>;
  readonly events: PubSub.PubSub<RoomEvent>;
}

const titles = [
  "general",
  "random",
  "design",
  "frontend",
  "backend",
  "releases",
  "incidents",
  "hiring",
  "music",
  "books",
  "games",
  "coffee",
];

export const PEOPLE = 1_000;
const personName = (index: number) => `person-${String(index).padStart(4, "0")}`;
const statuses = ["around", "away", "busy", "out today"];

export class Backend extends Context.Service<
  Backend,
  {
    readonly knobs: Ref.Ref<Knobs>;
    /** Waits the set latency, then fails as an outage at the set rate. */
    readonly gate: (procedure: string) => Effect.Effect<void, Refused>;
    readonly signIn: (name: string) => Effect.Effect<{ userId: string; token: string }, Refused>;
    readonly userOf: (token: string) => Effect.Effect<string, Refused>;
    readonly rooms: (filter: string) => Effect.Effect<ReadonlyArray<RoomSummary>, Refused>;
    readonly room: (roomId: string) => Effect.Effect<RoomDetail, Refused>;
    readonly join: (roomId: string) => Effect.Effect<{ members: number }, Refused>;
    readonly post: (
      author: string,
      roomId: string,
      text: string,
      replyTo: string | null
    ) => Effect.Effect<Message, Refused>;
    readonly follow: (roomId: string, after: string | null) => Stream.Stream<RoomEvent, Refused>;
    readonly people: Effect.Effect<ReadonlyArray<string>>;
    readonly person: (
      userId: string
    ) => Effect.Effect<{ userId: string; name: string; status: string }, Refused>;
  }
>()("playground/Backend") {
  static readonly layer = (initial: Knobs) =>
    Layer.effect(
      Backend,
      Effect.gen(function* () {
        const knobs = yield* Ref.make(initial);
        const rooms = new Map<string, Room>();
        for (const title of titles) {
          rooms.set(title, {
            roomId: title,
            title: `#${title}`,
            members: 3 + title.length,
            messages: [],
            events: yield* PubSub.unbounded<RoomEvent>(),
          });
        }
        const tokens = new Map<string, string>();
        let sequence = 0;

        const gate = (procedure: string) =>
          Effect.gen(function* () {
            const { latencyMs, failureRate } = yield* Ref.get(knobs);
            if (latencyMs > 0) {
              yield* Effect.sleep(latencyMs);
            }
            if ((yield* Random.next) < failureRate) {
              return yield* new Refused({ reason: `${procedure}: the server is having an outage` });
            }
          });

        const roomOf = (roomId: string) => {
          const room = rooms.get(roomId);
          return room === undefined
            ? Effect.fail(new Refused({ reason: `no room named ${roomId}` }))
            : Effect.succeed(room);
        };

        const append = (room: Room, author: string, text: string, replyTo: string | null) =>
          Effect.gen(function* () {
            sequence += 1;
            const message: Message = {
              messageId: `m${sequence}`,
              roomId: room.roomId,
              author,
              text,
              replyTo,
              sentAt: Date.now(),
            };
            room.messages.push(message);
            yield* PubSub.publish(room.events, { _tag: "Posted", message });
            return message;
          });

        // A bot keeps #general busy, and people come and go, so a followed room moves on its own.
        const general = rooms.get("general") as Room;
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            const index = yield* Random.nextIntBetween(0, PEOPLE);
            yield* append(general, personName(index), `ping ${general.messages.length + 1}`, null);
            general.members += (yield* Random.nextBoolean) ? 1 : -1;
            general.members = Math.max(1, general.members);
            yield* PubSub.publish(general.events, { _tag: "Members", members: general.members });
          }).pipe(Effect.repeat(Schedule.spaced("3 seconds")))
        );

        return Backend.of({
          knobs,
          gate,
          signIn: (name) =>
            name.trim() === ""
              ? Effect.fail(new Refused({ reason: "a name is required" }))
              : Effect.sync(() => {
                  const token = `token-${name.trim()}-${tokens.size + 1}`;
                  tokens.set(token, name.trim());
                  return { userId: name.trim(), token };
                }),
          userOf: (token) => {
            const user = tokens.get(token);
            return user === undefined
              ? Effect.fail(new Refused({ reason: "signed out" }))
              : Effect.succeed(user);
          },
          rooms: (filter) =>
            Effect.succeed(
              [...rooms.values()]
                .filter((room) => filter === "all" || room.title.includes(filter))
                .map(({ roomId, title, members }) => ({ roomId, title, members }))
            ),
          room: (roomId) =>
            Effect.map(roomOf(roomId), (room) => ({
              roomId: room.roomId,
              title: room.title,
              members: room.members,
              messages: [...room.messages],
            })),
          join: (roomId) =>
            Effect.gen(function* () {
              const room = yield* roomOf(roomId);
              room.members += 1;
              yield* PubSub.publish(room.events, { _tag: "Members", members: room.members });
              return { members: room.members };
            }),
          post: (author, roomId, text, replyTo) =>
            Effect.gen(function* () {
              if (text.trim() === "") {
                return yield* new Refused({ reason: "a message needs text" });
              }
              const room = yield* roomOf(roomId);
              return yield* append(room, author, text.trim(), replyTo);
            }),
          // Subscribes before reading the backlog, so a post between the two is not lost.
          follow: (roomId, after) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const room = yield* roomOf(roomId);
                const subscription = yield* PubSub.subscribe(room.events);
                const from = room.messages.findIndex((message) => message.messageId === after);
                const backlog = room.messages
                  .slice(from + 1)
                  .map((message): RoomEvent => ({ _tag: "Posted", message }));
                return Stream.concat(
                  Stream.fromIterable(backlog),
                  Stream.fromSubscription(subscription)
                );
              })
            ),
          people: Effect.sync(() =>
            Array.from({ length: PEOPLE }, (_, index) => personName(index))
          ),
          person: (userId) =>
            Effect.sync(() => {
              const index = Number(userId.slice("person-".length));
              return {
                userId,
                name: Number.isNaN(index) ? userId : `Person ${index}`,
                status: statuses[(Number.isNaN(index) ? 0 : index) % statuses.length] as string,
              };
            }),
        });
      })
    );
}
