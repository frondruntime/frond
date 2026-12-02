// The app's clients as plain promise code, for the by-hand side of the landing page's comparison:
// the same calls `../clients.ts` makes in Effect. Each honors its signal the way `fetch` does: once
// the signal aborts, the call rejects with the signal's reason and opens nothing. They only stand
// in for a server, so the site's type check has real signatures to hold the samples to.

export interface Account {
  readonly userId: string;
  readonly token: string;
}

export interface Socket {
  readonly close: () => void;
}

export interface Profile {
  readonly name: string;
}

const after = <A>(millis: number, signal: AbortSignal, value: () => A): Promise<A> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve(value());
    }, millis);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });

export const openSocket = (_token: string, signal: AbortSignal): Promise<Socket> =>
  after(120, signal, () => ({ close: () => undefined }));

export const fetchProfile = (userId: string, signal: AbortSignal): Promise<Profile> =>
  after(80, signal, () => ({ name: userId === "u1" ? "Ada" : userId }));

export const revokeToken = (_token: string): Promise<void> =>
  after(40, new AbortController().signal, () => undefined);
