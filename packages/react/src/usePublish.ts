// A component publishes on a channel from an event handler: `const publish = usePublish(signOut)`,
// then `publish(request)` on a click. The function is synchronous and answers nothing, like the
// runtime's publish, and stays the same across renders, so it can sit in an effect's dependencies.
import type { Frond } from "@frondruntime/core";
import { useCallback } from "react";
import { useRuntime } from "./provider";

/**
 * A function that publishes a value on `channel` in the nearest `FrondProvider`'s runtime: the
 * same function on every render with the same runtime and channel. Call it outside the render.
 */
export const usePublish = <A>(channel: Frond.Channel<A>): ((value: A) => void) => {
  const runtime = useRuntime();
  return useCallback(
    (value: A) => {
      runtime.publish(channel, value);
    },
    [runtime, channel]
  );
};
