// Printed by docs/public/work/operations.md.
import { Frond } from "@frondruntime/core";
import { Chat } from "./start";

// #region host
export function sendFromHost(runtime: Frond.Runtime, text: string, signal: AbortSignal) {
  const chat = runtime.handle(Chat, { roomId: "general" });
  return Frond.runEffect(chat.operations.send(text), { signal });
}
// #endregion
