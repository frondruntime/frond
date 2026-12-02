// The chat server's procedures, shared by the server and the app. The app speaks to the server only
// through these, over a WebSocket; it never learns what runs behind them.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const RoomSummary = Schema.Struct({
  roomId: Schema.String,
  title: Schema.String,
  members: Schema.Number,
});
export type RoomSummary = typeof RoomSummary.Type;

export const Message = Schema.Struct({
  messageId: Schema.String,
  roomId: Schema.String,
  author: Schema.String,
  text: Schema.String,
  replyTo: Schema.NullOr(Schema.String),
  sentAt: Schema.Number,
});
export type Message = typeof Message.Type;

export const RoomDetail = Schema.Struct({
  roomId: Schema.String,
  title: Schema.String,
  members: Schema.Number,
  messages: Schema.Array(Message),
});
export type RoomDetail = typeof RoomDetail.Type;

export const Person = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  status: Schema.String,
});
export type Person = typeof Person.Type;

/** What the server pushes about a room while someone follows it. */
export const RoomEvent = Schema.Union([
  Schema.TaggedStruct("Posted", { message: Message }),
  Schema.TaggedStruct("Members", { members: Schema.Number }),
]);
export type RoomEvent = typeof RoomEvent.Type;

/** The server refused a request: a bad input, an unknown room, or an outage. */
export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {}

export class SignIn extends Rpc.make("SignIn", {
  payload: { name: Schema.String },
  success: Schema.Struct({ userId: Schema.String, token: Schema.String }),
  error: Refused,
}) {}

export class Rooms extends Rpc.make("Rooms", {
  payload: { token: Schema.String, filter: Schema.String },
  success: Schema.Array(RoomSummary),
  error: Refused,
}) {}

export class OpenRoom extends Rpc.make("OpenRoom", {
  payload: { token: Schema.String, roomId: Schema.String },
  success: RoomDetail,
  error: Refused,
}) {}

export class Join extends Rpc.make("Join", {
  payload: { token: Schema.String, roomId: Schema.String },
  success: Schema.Struct({ members: Schema.Number }),
  error: Refused,
}) {}

export class Post extends Rpc.make("Post", {
  payload: {
    token: Schema.String,
    roomId: Schema.String,
    text: Schema.String,
    replyTo: Schema.NullOr(Schema.String),
  },
  success: Message,
  error: Refused,
}) {}

/** Follows a room from the message after `after`, the last one the caller holds, so none is missed. */
export class Follow extends Rpc.make("Follow", {
  payload: { token: Schema.String, roomId: Schema.String, after: Schema.NullOr(Schema.String) },
  success: RoomEvent,
  error: Refused,
  stream: true,
}) {}

export class People extends Rpc.make("People", {
  payload: { token: Schema.String },
  success: Schema.Array(Schema.String),
  error: Refused,
}) {}

export class Profile extends Rpc.make("Profile", {
  payload: { token: Schema.String, userId: Schema.String },
  success: Person,
  error: Refused,
}) {}

export class ChatRpcs extends RpcGroup.make(
  SignIn,
  Rooms,
  OpenRoom,
  Join,
  Post,
  Follow,
  People,
  Profile
) {}
