// Printed in docs/public/react/react.md.
import { Frond } from "@frondruntime/core";
import {
  FrondProvider,
  failureOf,
  handleOf,
  useHandle,
  useNode,
  useNodeRead,
  useNodes,
} from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Effect, Predicate } from "effect";
import { Component, type ReactNode, Suspense } from "react";
import { Profile } from "./nodes";
import { Chat, Room } from "./start";

// #region screen
function Header({ roomId }: { readonly roomId: string }) {
  const room = useNode(Room, { roomId });
  return <h1>{room.result.title}</h1>;
}

function Messages({ roomId }: { readonly roomId: string }) {
  const { room, chat } = useNodes({ room: [Room, { roomId }], chat: [Chat, { roomId }] });
  const viewers = useValue(room.result.$viewers);
  const messages = useValue(chat.result.$messages);
  return (
    <p>
      {viewers} viewers, {messages.length} messages
    </p>
  );
}

function Author({ userId }: { readonly userId: string }) {
  const state = useNodeRead(Profile, { userId });
  switch (state._tag) {
    case "Idle":
    case "Pending":
      return <p>Loading</p>;
    case "Ready":
      return <p>{state.value.result.name}</p>;
    case "Failed":
    case "Defect":
      return <p>Could not load the author</p>;
  }
}

function JoinButton({ roomId }: { readonly roomId: string }) {
  const room = useHandle(Room, { roomId });
  return (
    <button type="button" onClick={() => Frond.runEffect(room.operations.join())}>
      Join
    </button>
  );
}

export function RoomScreen({
  runtime,
  roomId,
  userId,
}: {
  readonly runtime: Frond.Runtime;
  readonly roomId: string;
  readonly userId: string;
}) {
  return (
    <FrondProvider runtime={runtime}>
      <Suspense fallback={<p>Loading room</p>}>
        <Header roomId={roomId} />
        <Messages roomId={roomId} />
        <Author userId={userId} />
        <JoinButton roomId={roomId} />
      </Suspense>
    </FrondProvider>
  );
}
// #endregion

// #region retry
export function RetryNode({
  error,
  reset,
}: {
  readonly error: unknown;
  readonly reset: () => void;
}) {
  const handle = handleOf(error);
  if (handle === undefined) {
    return <p>Could not load the room</p>;
  }
  const retry = async () => {
    await Effect.runPromise(handle.retry);
    reset();
  };
  return (
    <button type="button" onClick={retry}>
      Retry
    </button>
  );
}
// #endregion

// #region boundary
// What the fallback says, read from the failure the node declared.
export const messageOf = (error: unknown): string => {
  const failure = failureOf(error);
  switch (failure?._tag) {
    case "Failure":
      return Predicate.isTagged(failure.error, "ProfileUnavailable")
        ? "The profile is unavailable right now"
        : "Could not load the profile";
    case "Interrupted":
      return failure.reason === "Stopped" ? "The app is closing" : "Loading stopped, try again";
    default:
      return "Something went wrong";
  }
};

// The runtime hands what a node failed or died with to the app's reporters, by its class: a failure
// classed `expected` or `silent` is left out on purpose. So the boundary reports only an error Frond
// did not throw, such as a bug in a component's render.
export const reportable = (error: unknown): boolean => failureOf(error) === undefined;

export class ProfileBoundary extends Component<
  { readonly report: (error: unknown) => void; readonly children: ReactNode },
  { readonly error: unknown; readonly failed: boolean }
> {
  override state = { error: undefined, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown) {
    if (reportable(error)) this.props.report(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <p>{messageOf(this.state.error)}</p>
        <RetryNode
          error={this.state.error}
          reset={() => this.setState({ error: undefined, failed: false })}
        />
      </>
    );
  }
}

// A new `key` starts a fresh boundary, so a failure on one user does not stay up for the next.
export function AuthorCard(props: {
  readonly userId: string;
  readonly report: (error: unknown) => void;
}) {
  return (
    <ProfileBoundary key={props.userId} report={props.report}>
      <Suspense fallback={<p>Loading</p>}>
        <AuthorName userId={props.userId} />
      </Suspense>
    </ProfileBoundary>
  );
}

function AuthorName({ userId }: { readonly userId: string }) {
  return <p>{useNode(Profile, { userId }).result.name}</p>;
}
// #endregion
