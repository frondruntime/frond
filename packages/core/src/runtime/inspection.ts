// What `runtime.inspect` answers: every instance the runtime made, read at the call from what the
// runtime already keeps, as plain data a tool can print or compare.
//
// It is a plain function, not a Sorus computed: a reader that pulls once needs no subscription,
// and a computed would need a box for the instance list and for each instance's links, state the
// runtime does not keep. It reads the instance's own boxes untracked, so its state, params and
// refresh state are the objects a handle reads at that moment, and a read inside a place tracks
// nothing. It runs no author code: a dependency is read off the links its dependents' reads made,
// never off the declaration, which is the author's function.
//
// Unlike an event, an entry carries application values, as they are: the key, the value, the
// failure, the defect and the params. It walks and copies none of them.
import { Realm } from "@frondruntime/sorus-effect";
import type { NodeBase } from "../nodeBase";
import type { RefreshState } from "../refresh";
import type { ValidityState } from "../validity";
import type { Lifetime, Link } from "./incarnation";
import type { InstanceOptions } from "./instance";
import {
  busyOf,
  type InstanceState,
  landedAtOf,
  projectionOf,
  refreshStateOf,
  validityOf,
} from "./instanceState";
import type { Projection } from "./projection";

/** One instance as `runtime.inspect` reads it. */
export type Inspected = InspectedBase & InspectedState;

/** What every entry holds, whatever its state. */
export interface InspectedBase {
  /** The node's declared name, as its events carry it. */
  readonly node: string;
  /** The instance's ordinal in its runtime, as its events carry it: 1 for the first made. */
  readonly instance: number;
  /**
   * The text that names the instance among its class's: the canonical form of what its key's
   * projection answers, or of the whole key without one; `""` for a singleton.
   */
  readonly identity: string;
  /** The frozen copy of the key the instance was named with; `undefined` for a node without one. */
  readonly key: unknown;
  /** The instance's latest incarnation, as its events count it; 0 before its first acquire. */
  readonly incarnation: number;
  /** What the handle's `params` reads. */
  readonly params: unknown;
  /** What the handle's `refreshState` reads. */
  readonly refreshState: RefreshState;
  /** What the handle's `busy` reads: whether work is in flight on the instance. */
  readonly busy: boolean;
  /** What the handle's `landedAt` reads: when its value last landed, `undefined` with none. */
  readonly landedAt: number | undefined;
  /** What the handle's `validity.state` reads. */
  readonly validity: ValidityState;
  /** The declared name of the operation, or `refresh`, whose call the lane runs now. */
  readonly call?: string;
  /** Present only on a node that declares live: whether a run of its live body is going. */
  readonly live?: boolean;
  /**
   * The ordinals of the instances the current incarnation is linked to, read when its acquire
   * read them: none before it read any, and none once it ended.
   */
  readonly dependencies: ReadonlyArray<number>;
}

/**
 * The handle's `state` at the same moment, by its tag: on `Ready` the result its node instance
 * holds, the failure on `Failed`, and the defect on `Defect`, each the object the state holds.
 */
export type InspectedState =
  | { readonly state: "Idle" | "Pending" }
  | { readonly state: "Ready"; readonly value: unknown }
  | { readonly state: "Failed"; readonly failure: unknown }
  | { readonly state: "Defect"; readonly defect: unknown };

/**
 * Every instance of a runtime, in the order they were made, but those destroyed; none once `stop`
 * began.
 */
export type Inspection = ReadonlyArray<Inspected>;

/**
 * One instance's part of an inspection, read from its own state: everything but its name, its
 * ordinal, its identity text and its dependencies' ordinals, which only the runtime knows, and what finds those: its
 * unended incarnation's lifetime and the links its dependents' reads made.
 */
export interface InstanceReading {
  readonly fields: Omit<InspectedBase, "node" | "instance" | "identity" | "dependencies"> &
    InspectedState;
  readonly lifetime: Lifetime | undefined;
  readonly dependents: ReadonlySet<Link>;
}

/**
 * An instance as the runtime made it: the node's name, its ordinal, its identity text, and how to
 * read the instance.
 */
export interface Made {
  readonly node: string;
  readonly ordinal: number;
  readonly identity: string;
  readonly instance: { readonly inspect: () => InstanceReading };
}

const stateOf = (projection: Projection<unknown>): InspectedState => {
  switch (projection._tag) {
    case "Idle":
    case "Pending":
      return { state: projection._tag };
    case "Ready":
      // The value an incarnation holds is its node instance; a tool reads the result it holds.
      return { state: "Ready", value: (projection.value as NodeBase).result };
    case "Failed":
      return { state: "Failed", failure: projection.failure };
    case "Defect":
      return { state: "Defect", defect: projection.defect };
  }
};

const noLinks: ReadonlySet<Link> = new Set();

/** Reads one instance; see the module comment. */
export const readInstance = <A, E>(
  shared: InstanceState<A>,
  options: InstanceOptions<A, E>
): InstanceReading => {
  const { phase, incarnation } = shared.cell;
  // A box made holds what the last job wrote, which keeps an equal value it was handed as it was,
  // so it is read; one not made yet holds what its field derives.
  const { state, params, refreshState, busy, landedAt, validity } = Realm.untracked(
    shared.realm,
    (read) => ({
      state: shared.stateBox === undefined ? projectionOf(shared) : read(shared.stateBox),
      params: (shared.paramsBox === undefined ? shared.params : read(shared.paramsBox)).value,
      refreshState:
        shared.refreshBox === undefined ? refreshStateOf(shared) : read(shared.refreshBox),
      busy: shared.busyBox === undefined ? busyOf(shared) : read(shared.busyBox),
      landedAt: shared.landedBox === undefined ? landedAtOf(shared) : read(shared.landedBox),
      validity: shared.validityBox === undefined ? validityOf(shared) : read(shared.validityBox),
    })
  );
  const call = phase._tag === "Running" ? phase.call.name : undefined;
  // A run is going until its fiber exits: an interrupt, a defect, or a body that returned.
  const run = shared.current?.live;
  const live =
    options.live === undefined
      ? undefined
      : run !== undefined && run.fiber.pollUnsafe() === undefined;
  return {
    fields: {
      key: options.key,
      incarnation,
      ...stateOf(state),
      params,
      refreshState,
      busy,
      landedAt,
      validity,
      ...(call === undefined ? {} : { call }),
      ...(live === undefined ? {} : { live }),
    },
    lifetime: shared.unended?.lifetime,
    dependents: shared.dependents ?? noLinks,
  };
};

/**
 * Inspects the instances `made`, in order. A dependent's link is matched to its instance by the
 * lifetime it carries, the one its unended incarnation holds, so an ended link names nothing.
 */
export const inspect = (made: ReadonlyArray<Made>): Inspection => {
  const readings = made.map((each) => ({
    node: each.node,
    ordinal: each.ordinal,
    identity: each.identity,
    ...each.instance.inspect(),
  }));
  // A dependent is found by its lifetime, and its place in `readings` takes its dependencies.
  const indexOf = new Map<Lifetime, number>();
  readings.forEach(({ lifetime }, index) => {
    if (lifetime !== undefined) {
      indexOf.set(lifetime, index);
    }
  });
  const dependencies = readings.map((): Array<number> => []);
  readings.forEach(({ dependents, ordinal }) => {
    for (const link of dependents) {
      const dependent = link.lifetime.ended ? undefined : indexOf.get(link.lifetime);
      if (dependent !== undefined) {
        dependencies[dependent]?.push(ordinal);
      }
    }
  });
  return readings.map(({ node, ordinal, identity, fields }, index) => ({
    node,
    instance: ordinal,
    identity,
    ...fields,
    dependencies: dependencies[index] ?? [],
  }));
};
