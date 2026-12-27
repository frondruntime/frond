// What the Frond adapters import from core beside the `Frond` namespace: `@frondruntime/core/adapter`.
// An adapter compares a node's params as the runtime does, by their params text.

// A tool finds a node class by its declared name, the name its events and inspection carry, and
// lists each operation's input schema, to show it and to decode what it is handed.
export { nodeName, operationInputs } from "./node";
export { paramsText } from "./params";
// An adapter throws a failed node's state as an `Outcome`, which finds that state's report.
export { outcomeOfState } from "./report";
// A tool that found an instance in an inspection finds its class by identity, as the runtime keys
// it, since a program may hold two classes that declare one name.
export { nodeAt } from "./runtime/nodeAt";
