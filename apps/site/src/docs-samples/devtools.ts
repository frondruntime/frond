// Printed in docs/public/tools/devtools.md.
import { Frond } from "@frondruntime/core";
import {
  type AnyNodeClass,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  type AttachOptions,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  Protocol,
} from "@frondruntime/devtools";
import { Effect, Logger } from "effect";

// #region attach
export function attachLocalChat(
  runtime: Parameters<typeof ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED>[0],
  realm: NonNullable<AttachOptions["realm"]>,
  // The tap the runtime was started with, whose failure reports and log lines the hub then sees.
  tap: AttachOptions["tap"],
  nodes: ReadonlyArray<AnyNodeClass> = []
) {
  return ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "chat",
    realm,
    tap,
    actions: { nodes },
  });
}
// #endregion

// #region tap
export function startWithTap(realm: NonNullable<AttachOptions["realm"]>) {
  const tap = DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED();
  // The tap's reporter takes failure reports; its logger takes log lines.
  const start = Frond.Runtime.start({
    realm,
    reporters: [tap.reporter],
    closeTimeout: "5 seconds",
  }).pipe(Effect.provide(Logger.layer([tap.logger], { mergeWithExisting: true })));
  return { tap, start };
}
// #endregion
