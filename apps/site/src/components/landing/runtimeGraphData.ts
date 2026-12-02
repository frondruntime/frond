// The hero graph's nodes are the landing's chat app, the classes `landing/sections.tsx` declares
// and the docs build on, so the hero, the sections, and the docs show one app.

export type RuntimeNodeId =
  | "session"
  | "ticker"
  | "transport"
  | "profile"
  | "directory"
  | "room"
  | "chat";

export type RuntimeNode = {
  readonly id: RuntimeNodeId;
  readonly label: string;
  readonly tag: string;
};

export type RuntimeEdge = {
  readonly id: string;
  readonly source: RuntimeNodeId;
  readonly target: RuntimeNodeId;
};

export const runtimeNodes: ReadonlyArray<RuntimeNode> = [
  {
    id: "session",
    label: "session",
    tag: "Session",
  },
  {
    id: "ticker",
    label: "ticker",
    tag: "Ticker",
  },
  {
    id: "transport",
    label: "transport",
    tag: "Transport",
  },
  {
    id: "profile",
    label: "profile",
    tag: "Profile",
  },
  {
    id: "directory",
    label: "directory",
    tag: "Directory",
  },
  {
    id: "room",
    label: "room",
    tag: "Room",
  },
  {
    id: "chat",
    label: "chat",
    tag: "Chat",
  },
];

// The dependencies the classes declare, one edge from each dependency to the node that reads it.
export const runtimeEdges: ReadonlyArray<RuntimeEdge> = [
  { id: "session-transport", source: "session", target: "transport" },
  { id: "transport-profile", source: "transport", target: "profile" },
  { id: "transport-directory", source: "transport", target: "directory" },
  { id: "transport-room", source: "transport", target: "room" },
  { id: "transport-chat", source: "transport", target: "chat" },
  { id: "room-chat", source: "room", target: "chat" },
];
