// The host: makes the realm, starts the runtime, attaches the devtools in development, and renders.
import { Frond } from "@frondruntime/core";
import {
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED,
  Protocol,
} from "@frondruntime/devtools";
import { FrondProvider } from "@frondruntime/react";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Directory } from "./app/directory";
import { Room } from "./app/room";
import { Session } from "./app/session";
import { App } from "./ui/app";
import "./style.css";

const realm = Realm.make();
const runtime = await Effect.runPromise(Frond.Runtime.start({ realm, closeTimeout: "5 seconds" }));

if (import.meta.env.DEV && new URLSearchParams(location.search).has("devtools")) {
  // With `?devtools`, a local hub (`frond-hub`) shows this runtime to an agent; actions reach
  // these nodes only.
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED(runtime, {
    url: Protocol.defaultAttachUrl,
    name: "playground",
    realm,
    actions: { nodes: [Session, Directory, Room] },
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
