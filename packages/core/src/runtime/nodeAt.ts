// Which node class made one of a runtime's instances, for a tool that found the instance by its
// node name and key text in `runtime.inspect()`: the runtime keys instances by class identity, and
// a program may hold two classes that declare one name, but one runtime claims each name for one
// class, so the name an inspection carries finds the class through the runtime that made it.
import { nodeAtKey, type Runtime } from "./runtime";

/** The node class `runtime` knows under the name `node`; `undefined` for none. */
export const nodeAt = (runtime: Runtime, node: string): unknown => runtime[nodeAtKey](node);
