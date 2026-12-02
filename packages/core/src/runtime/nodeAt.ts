// Which node class made one of a runtime's instances, for a tool that found the instance by its
// ordinal in `runtime.inspect()`: the runtime keys instances by class identity, and a program may
// hold two classes that declare one name, so the name an inspection carries does not find the
// class.
import { nodeAtKey, type Runtime } from "./runtime";

/** The node class of `runtime`'s instance with `ordinal`; `undefined` for none, or once destroyed. */
export const nodeAt = (runtime: Runtime, ordinal: number): unknown => runtime[nodeAtKey](ordinal);
