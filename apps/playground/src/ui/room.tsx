// One room: its messages, its members, a join button, and the composer. The composer's draft lives
// in the room's result, so it survives switching rooms and back.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { Source } from "@frondruntime/sorus";
import { useValue } from "@frondruntime/sorus-react";
import { Effect } from "effect";
import { memo, useEffect } from "react";
import { Directory } from "../app/directory";
import { Room } from "../app/room";
import type { Message } from "../protocol/chat";

export function RoomView({
  roomId,
  onOpenThread,
}: {
  readonly roomId: string;
  readonly onOpenThread: (messageId: string) => void;
}) {
  const room = useNode(Room, { roomId });
  const handle = useHandle(Room, { roomId });
  const directory = useHandle(Directory);
  const members = useValue(room.result.$members);
  const joined = useValue(room.result.$joined);
  const validity = useValue(handle.validity.state);

  // Coming back to a room marks what it holds stale, and the runtime loads its history again.
  useEffect(() => () => void Frond.runEffect(handle.validity.invalidate), [handle]);

  return (
    <section className="room">
      <header>
        <h2>{room.result.title}</h2>
        <span className="muted">
          {members} members{validity._tag === "Stale" ? " · refreshing" : ""}
        </span>
        <button
          type="button"
          disabled={joined}
          // A join changes the room's member count, which the directory lists too.
          onClick={() =>
            void Frond.runEffect(
              Effect.andThen(handle.operations.join(), directory.validity.invalidate)
            )
          }
        >
          {joined ? "Joined" : "Join"}
        </button>
      </header>
      <Messages room={room} onOpenThread={onOpenThread} />
      <Composer room={room} />
    </section>
  );
}

const Messages = memo(function Messages({
  room,
  onOpenThread,
}: {
  readonly room: Room;
  readonly onOpenThread: (messageId: string) => void;
}) {
  const messages = useValue(room.result.$messages);
  const roots = messages.filter((message) => message.replyTo === null);
  return (
    <ol className="messages">
      {roots.map((message) => (
        <MessageRow
          key={message.messageId}
          message={message}
          replies={messages.filter((reply) => reply.replyTo === message.messageId).length}
          onOpenThread={onOpenThread}
        />
      ))}
    </ol>
  );
});

const MessageRow = memo(function MessageRow({
  message,
  replies,
  onOpenThread,
}: {
  readonly message: Message;
  readonly replies: number;
  readonly onOpenThread: (messageId: string) => void;
}) {
  return (
    <li>
      <strong>{message.author}</strong> {message.text}{" "}
      <button type="button" className="link" onClick={() => onOpenThread(message.messageId)}>
        {replies === 0 ? "reply" : `${replies} replies`}
      </button>
    </li>
  );
});

function Composer({ room }: { readonly room: Room }) {
  const handle = useHandle(Room, room.key);
  const draft = useValue(room.result.$draft);
  const send = async () => {
    const text = Source.peek(room.result.$draft);
    room.setDraft("");
    const outcome = await Frond.runEffect(handle.operations.post({ text, replyTo: null }));
    // Give the text back, so a failed send loses nothing: after whatever was typed since.
    if (outcome._tag !== "Success") {
      const current = Source.peek(room.result.$draft);
      room.setDraft(current === "" ? text : `${current} ${text}`);
    }
  };
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <input
        value={draft}
        placeholder="Write a message"
        onChange={(event) => room.setDraft(event.target.value)}
      />
      <button type="submit" disabled={draft.trim() === ""}>
        Send
      </button>
    </form>
  );
}
