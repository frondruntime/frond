// The replies to one message, beside the room.
import { Frond } from "@frondruntime/core";
import { useHandle, useNode } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { useState } from "react";
import { Thread } from "../app/thread";

export function ThreadView({
  roomId,
  messageId,
  onClose,
}: {
  readonly roomId: string;
  readonly messageId: string;
  readonly onClose: () => void;
}) {
  const thread = useNode(Thread, { roomId, messageId });
  const handle = useHandle(Thread, { roomId, messageId });
  const root = useValue(thread.result.$root);
  const replies = useValue(thread.result.$replies);
  const [text, setText] = useState("");
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const send = async () => {
    const sent = text;
    setText("");
    setFailure(undefined);
    const outcome = await Frond.runEffect(handle.operations.reply(sent));
    if (outcome._tag !== "Success") {
      // Give the text back after whatever was typed since, and say the reply did not go.
      setText((current) => (current === "" ? sent : `${current} ${sent}`));
      setFailure(Frond.Report.from(outcome)?.code ?? outcome._tag);
    }
  };
  return (
    <aside className="thread">
      <header>
        <h3>Thread</h3>
        <button type="button" className="link" onClick={onClose}>
          close
        </button>
      </header>
      {root === undefined ? null : (
        <p>
          <strong>{root.author}</strong> {root.text}
        </p>
      )}
      <ol className="messages">
        {replies.map((reply) => (
          <li key={reply.messageId}>
            <strong>{reply.author}</strong> {reply.text}
          </li>
        ))}
      </ol>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input value={text} placeholder="Reply" onChange={(event) => setText(event.target.value)} />
        <button type="submit" disabled={text.trim() === ""}>
          Reply
        </button>
      </form>
      {failure === undefined ? null : <p className="failure">Reply not sent: {failure}</p>}
    </aside>
  );
}
