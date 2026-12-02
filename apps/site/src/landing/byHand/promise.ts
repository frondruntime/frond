// A helper the by-hand side of the landing page's comparison uses and does not count: a reader who
// writes the app by hand would write it once too, or take it from a library.

export interface RetryOptions {
  /** How many times to try again after the first attempt fails. */
  readonly times: number;
  /** The wait before the first retry, in milliseconds; each later wait doubles. */
  readonly backoff: number;
  /** Stops retrying once it aborts: the attempt in flight rejects with the signal's reason. */
  readonly signal: AbortSignal;
}

const wait = (millis: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, millis);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });

/** Runs `attempt`, and again after each failure, `times` more times, the waits doubling. */
export async function retry<A>(options: RetryOptions, attempt: () => Promise<A>): Promise<A> {
  for (let retries = 0; ; retries += 1) {
    try {
      return await attempt();
    } catch (cause) {
      options.signal.throwIfAborted();
      if (retries >= options.times) throw cause;
      await wait(options.backoff * 2 ** retries, options.signal);
    }
  }
}
