// What the app takes from its host: where the chat server is, and where the signed-in name is kept.
// Each is a `Context.Reference`, the one kind of service a node's body may read, with a default
// for the browser; `main.tsx` keeps the defaults and the tests provide their own around
// `Frond.Runtime.start`.
import { Context } from "effect";

/** The chat server's WebSocket address. */
export const ServerUrl = Context.Reference<string>("playground/ServerUrl", {
  defaultValue: () =>
    typeof location === "undefined"
      ? "ws://127.0.0.1:8787/rpc"
      : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`,
});

/** Where the name the person signed in with is kept between visits. */
export interface NameStore {
  readonly load: () => string | undefined;
  readonly save: (name: string) => void;
  readonly clear: () => void;
}

const key = "playground.name";

export const Names = Context.Reference<NameStore>("playground/Names", {
  defaultValue: () => ({
    load: () => globalThis.localStorage?.getItem(key) ?? undefined,
    save: (name) => globalThis.localStorage?.setItem(key, name),
    clear: () => globalThis.localStorage?.removeItem(key),
  }),
});

/** A store that keeps the name in memory, for a test or a host without storage. */
export const memoryNames = (initial?: string): NameStore => {
  let name = initial;
  return {
    load: () => name,
    save: (next) => {
      name = next;
    },
    clear: () => {
      name = undefined;
    },
  };
};
