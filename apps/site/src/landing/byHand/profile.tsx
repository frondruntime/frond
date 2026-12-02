// The by-hand side of the landing page's comparison: the hero graph's Profile and the component that
// reads it, in plain React with no library, written to get every numbered problem right. The page prints the region with
// its imports.
import { useEffect, useState } from "react";
import { fetchProfile, type Profile, type Socket } from "./api";
import { retry } from "./promise";
import { useSocket } from "./transport";

// #region file
// One cache per socket: a new sign-in opens a new socket and starts empty.
const caches = new WeakMap<Socket, Map<string, Promise<Profile>>>();

function load(socket: Socket, userId: string): Promise<Profile> {
  const cache = caches.get(socket) ?? new Map<string, Promise<Profile>>();
  caches.set(socket, cache);
  const cached = cache.get(userId);
  if (cached !== undefined) return cached;
  const signal = AbortSignal.timeout(10_000);
  const attempt = () => fetchProfile(userId, signal);
  const request = retry({ times: 3, backoff: 200, signal }, attempt);
  cache.set(userId, request);
  request.catch(() => cache.get(userId) === request && cache.delete(userId));
  return request;
}

type Answer = { readonly socket: Socket; readonly userId: string } & (
  | { readonly profile: Profile }
  | { readonly cause: unknown }
);

export function useProfile(userId: string): Profile | undefined {
  const socket = useSocket();
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    if (socket === undefined) return;
    let current = true;
    load(socket, userId).then(
      (profile) => current && setAnswer({ socket, userId, profile }),
      (cause) => current && setAnswer({ socket, userId, cause })
    );
    return () => {
      current = false;
    };
  }, [socket, userId]);
  if (answer?.socket !== socket || answer?.userId !== userId) return undefined;
  if ("cause" in answer) throw answer.cause;
  return answer.profile;
}

export const Greeting = ({ userId }: { readonly userId: string }) => {
  const profile = useProfile(userId);
  if (profile === undefined) return null;
  return <h1>Hello, {profile.name}</h1>;
};
// #endregion
