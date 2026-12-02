// Nodes read in layers before a subtree renders. Each layer is a `useNodes` map or list read in its own
// component, which renders the next layer only once its own nodes are `Ready`: the nodes of one
// layer acquire side by side, and a later layer starts only after the earlier ones.
import type { ReactNode } from "react";
import { type ErasedEntries, type NodeEntries, useNodeList } from "./useNodes";

type Layer = ErasedEntries;

export interface PreloadProps<Layers extends ReadonlyArray<object>> {
  /** The layers in the order they are read, each a map or a list of entries as `useNodes` takes. */
  readonly nodes: Layers & { readonly [Index in keyof Layers]: NodeEntries<Layers[Index]> };
  readonly children?: ReactNode;
}

/** Reads one layer, then renders what follows it. */
const PreloadLayer = ({
  layer,
  children,
}: {
  readonly layer: Layer;
  readonly children: ReactNode;
}): ReactNode => {
  useNodeList(layer);
  return children;
};

/** Reads the layers from `index` on, each inside the one before it, then renders the children. */
const PreloadLayers = ({
  layers,
  index,
  children,
}: {
  readonly layers: ReadonlyArray<Layer>;
  readonly index: number;
  readonly children?: ReactNode;
}): ReactNode => {
  const layer = layers[index];
  if (layer === undefined) {
    return children;
  }
  return (
    <PreloadLayer layer={layer}>
      <PreloadLayers layers={layers} index={index + 1}>
        {children}
      </PreloadLayers>
    </PreloadLayer>
  );
};

/**
 * Renders its children once the nodes of every layer are `Ready`, reading the layers in turn:
 * `<Preload nodes={[{ session: [Session] }, { orders: [Orders, { shopId }] }]}>`. Each layer is a
 * map or a list of entries as `useNodes` takes; its nodes acquire side by side, and a layer starts only once
 * the layers before it are `Ready`. Suspends while a layer acquires and throws its failure for the
 * nearest error boundary, as `useNodes` does. With no layers it renders its children at once.
 */
export const Preload = <const Layers extends ReadonlyArray<object>>({
  nodes,
  children,
}: PreloadProps<Layers>): ReactNode => (
  // Each layer's entries are checked against their nodes above, which the erased list cannot carry.
  <PreloadLayers layers={nodes as ReadonlyArray<Layer>} index={0}>
    {children}
  </PreloadLayers>
);
