// The runtime a tree reads its nodes from, handed down through React context.
import type { Frond } from "@frondruntime/core";
import { createContext, type ReactNode, useContext } from "react";

const RuntimeContext = createContext<Frond.Runtime | undefined>(undefined);

export interface FrondProviderProps {
  /**
   * The runtime every `useNode` below reads from. The tree does not start or stop it. On a hot
   * reload the host hands over a runtime started anew, then stops the old one, and the tree
   * acquires again from the new one: a stop that comes first answers the mounted tree's reads
   * `Stopped`, which its error boundaries catch.
   */
  readonly runtime: Frond.Runtime;
  readonly children?: ReactNode;
}

/** Hands a runtime to the tree below it. */
export const FrondProvider = ({ runtime, children }: FrondProviderProps): ReactNode => (
  <RuntimeContext value={runtime}>{children}</RuntimeContext>
);

/** The runtime of the nearest `FrondProvider`. Throws when there is none. */
export const useRuntime = (): Frond.Runtime => {
  const runtime = useContext(RuntimeContext);
  if (runtime === undefined) {
    throw new Error("useRuntime needs a FrondProvider above it");
  }
  return runtime;
};
