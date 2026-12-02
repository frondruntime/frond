// Printed in docs/public/react/react.md.
import { Frond } from "@frondruntime/core";
import {
  FrondProvider,
  handleOf,
  useHandle,
  useNode,
  useNodeRead,
  useNodes,
} from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { Suspense } from "react";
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
