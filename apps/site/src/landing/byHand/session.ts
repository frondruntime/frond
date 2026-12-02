// The signed-in account as a small store, for the by-hand side of the landing page's comparison.
// It stands where the app keeps its session; the page does not print it, as it does not print
// Frond's `Session` node.
import { useSyncExternalStore } from "react";
import type { Account } from "./api";

let session: Account | undefined;
const listeners = new Set<() => void>();

export const getSession = (): Account | undefined => session;

export function setSession(next: Account | undefined): void {
  session = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useSession = (): Account | undefined => useSyncExternalStore(subscribe, getSession);
