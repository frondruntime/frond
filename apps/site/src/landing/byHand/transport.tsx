// The by-hand side of the landing page's comparison, one file of three: plain React, no library,
// written to get every numbered problem right. The page prints the region with its imports.
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";
import { type Account, openSocket, type Socket } from "./api";
import { useSession } from "./session";

// #region file
const SocketContext = createContext<Socket | undefined>(undefined);

type Result = { readonly socket: Socket } | { readonly cause: unknown };
type Opened = { readonly session: Account } & Result;

export function TransportProvider(props: { readonly children: ReactNode }) {
  const session = useSession();
  const [opened, setOpened] = useState<Opened>();

  useEffect(() => {
    if (session === undefined) return;
    const closed = new AbortController();
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(5_000)]);
    let open: Socket | undefined;
    openSocket(session.token, signal).then(
      (socket) => {
        if (closed.signal.aborted) return socket.close();
        open = socket;
        setOpened({ session, socket });
      },
      (cause) => {
        if (!closed.signal.aborted) setOpened({ session, cause });
      }
    );
    return () => {
      closed.abort();
      open?.close();
    };
  }, [session]);

  // A socket opened for an earlier session is closed: it is never handed out.
  const current = opened?.session === session ? opened : undefined;
  if (current !== undefined && "cause" in current) throw current.cause;
  return <SocketContext value={current?.socket}>{props.children}</SocketContext>;
}

export const useSocket = () => useContext(SocketContext);
// #endregion
