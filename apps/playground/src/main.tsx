// The host: makes the realm, starts the runtime, attaches the devtools in development, and renders.
import { Frond } from "@frondruntime/core";
import {
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  Protocol,
} from "@frondruntime/devtools";
import { FrondProvider } from "@frondruntime/react";
import { Realm } from "@frondruntime/sorus";
import { Effect, Logger } from "effect";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Directory } from "./app/directory";
import { Room } from "./app/room";
import { Session, SignIn, SignOut } from "./app/session";
import { App } from "./ui/app";
import "./style.css";

// With `?devtools` in development, a local hub (`frond-hub`) shows this runtime to an agent.
const devtools = import.meta.env.DEV && new URLSearchParams(location.search).has("devtools");
const realm = Realm.make();
// The tap must exist before the runtime starts, which takes its reporters and loggers then.
const tap = devtools ? DEVTOOLS_TAP_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED() : undefined;
const runtime = await Effect.runPromise(
  Frond.Runtime.start({
    realm,
    reporters: tap === undefined ? [] : [tap.reporter],
    closeTimeout: "5 seconds",
  }).pipe(
    Effect.provide(Logger.layer(tap === undefined ? [] : [tap.logger], { mergeWithExisting: true }))
  )
);

if (tap !== undefined) {
  // The hub's log gets the failure reports, log lines and Sorus writes; its actions reach these
  // nodes and workflows only.
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "playground",
    realm,
    tap,
    sorus: { writes: true },
    actions: { nodes: [Session, Directory, Room], workflows: [SignIn, SignOut] },
  });
}

const root = document.getElementById("root");
if (root === null) {
  throw new Error("index.html has no #root");
}
createRoot(root).render(
  <StrictMode>
    <FrondProvider runtime={runtime}>
      <App />
    </FrondProvider>
  </StrictMode>
);
