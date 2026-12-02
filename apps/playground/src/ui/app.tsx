// The screen: the sign-in form while signed out, then the rooms, the open room and its thread, and
// the people list. Each part suspends and fails on its own.
import { Frond } from "@frondruntime/core";
import { useNodeRead, useRuntime } from "@frondruntime/react";
import { Suspense, useState } from "react";
import { Session, SignOut } from "../app/session";
import { Boundary } from "./boundary";
import { RoomList } from "./directory";
import { PeopleView } from "./people";
import { RoomView } from "./room";
import { ServerPanel } from "./serverPanel";
import { SignInForm } from "./signIn";
import { ThreadView } from "./thread";

export function App() {
  const session = useNodeRead(Session);
  return (
    <div className="app">
      <ServerPanel />
      {session._tag === "Ready" ? (
        <Signedin userId={session.value.result.userId} />
      ) : session._tag === "Failed" && session.failure._tag === "SignedOut" ? (
        <SignInForm />
      ) : session._tag === "Failed" || session._tag === "Defect" ? (
        <Boundary>
          <SessionFailed />
        </Boundary>
      ) : (
        <p className="muted">Connecting…</p>
      )}
    </div>
  );
}

function SessionFailed() {
  const runtime = useRuntime();
  return (
    <p className="failure">
      Could not reach the server.{" "}
      <button type="button" onClick={() => void Frond.runEffect(runtime.handle(Session).retry)}>
        Retry
      </button>{" "}
      {/* A name the server refused fails the same way on every retry: forget it instead. */}
      <button type="button" onClick={() => void Frond.runEffect(runtime.workflow(SignOut))}>
        Use another name
      </button>
    </p>
  );
}

type Tab = "rooms" | "people";

function Signedin({ userId }: { readonly userId: string }) {
  const runtime = useRuntime();
  const [tab, setTab] = useState<Tab>("rooms");
  const [roomId, setRoomId] = useState<string | undefined>("general");
  const [threadOf, setThreadOf] = useState<string | undefined>(undefined);
  return (
    <>
      <header className="top">
        <strong>{userId}</strong>
        <button type="button" onClick={() => setTab("rooms")} disabled={tab === "rooms"}>
          Rooms
        </button>
        <button type="button" onClick={() => setTab("people")} disabled={tab === "people"}>
          People
        </button>
        <button type="button" onClick={() => void Frond.runEffect(runtime.workflow(SignOut))}>
          Sign out
        </button>
      </header>
      {tab === "people" ? (
        <Boundary>
          <Suspense fallback={<p className="muted">Loading people…</p>}>
            <PeopleView />
          </Suspense>
        </Boundary>
      ) : (
        <main className="chat">
          <Boundary>
            <Suspense fallback={<p className="muted">Loading rooms…</p>}>
              <RoomList
                selected={roomId}
                onSelect={(next) => {
                  setRoomId(next);
                  setThreadOf(undefined);
                }}
              />
            </Suspense>
          </Boundary>
          {roomId === undefined ? null : (
            <Boundary key={roomId}>
              <Suspense fallback={<p className="muted">Opening room…</p>}>
                <RoomView roomId={roomId} onOpenThread={setThreadOf} />
              </Suspense>
            </Boundary>
          )}
          {roomId === undefined || threadOf === undefined ? null : (
            <Boundary key={threadOf}>
              <Suspense fallback={<p className="muted">Opening thread…</p>}>
                <ThreadView
                  roomId={roomId}
                  messageId={threadOf}
                  onClose={() => setThreadOf(undefined)}
                />
              </Suspense>
            </Boundary>
          )}
        </main>
      )}
    </>
  );
}
