// A node class's instance: `class Desk extends Frond.Node({ ... }, { ... }) { seats = 1 }`.
// The runtime constructs the class once per incarnation, after its acquire answers and before it lands
// `Ready`, so a field initializer and the constructor read the incarnation's `this.result`,
// `this.key`, `this.dependencies` and the runtime's `this.realm`. A refresh keeps the instance; an
// evict ends it, and the next acquire constructs another. The class body is arbitrary code: by
// convention state lives in the class, resources in the acquire, and reactions in live, but nothing
// is enforced. The constructor is synchronous and runs outside Effect, so it does no I/O; what it
// opens it hands to `this.addFinalizer`, which runs as the incarnation's scope closes. A
// constructor that throws fails the acquire with `NodeConstructionFailed`, and the scope closes,
// running every finalizer added so far.
//
// The base extends Sorus's `Model.Class`, a class whose fields are boxes and computed values of one
// realm. Sorus's constructor takes the realm, and a node class's constructor takes nothing, so the
// runtime hands the base what it reads through `building`, set only for the one synchronous `new`
// it makes; a `new` anywhere else throws.
import { type Computed, Model, type Realm } from "@frondruntime/sorus-effect";
import { Data, Effect, Scope } from "effect";

/** What the base reads as the runtime constructs a node class for one incarnation. */
export interface Building {
  readonly name: string;
  readonly key: unknown;
  readonly params: Computed<unknown>;
  readonly result: unknown;
  readonly dependencies: unknown;
  readonly hideDependencies: boolean;
  readonly operations: unknown;
  readonly realm: Realm;
  /** The incarnation's scope, whose close runs each finalizer the instance added. */
  readonly scope: Scope.Scope;
}

let building: Building | undefined;

// Each instance's incarnation scope, kept outside the instance so the class declares no private
// field, which a declaration of an anonymous node class could not name.
const scopes = new WeakMap<object, Scope.Scope>();

/**
 * The base of every node class `Frond.Node` makes, typed by the value its acquire answers, the
 * views of its dependencies, its key, its params, and its operations as a handle calls them.
 */
export class NodeBase<
  A = unknown,
  Views = unknown,
  K = unknown,
  P = unknown,
  Operations = unknown,
> extends Model.Class {
  /** The node's declared name. */
  declare readonly name: string;
  /** The frozen copy of the key the instance was named with; `undefined` for a singleton. */
  declare readonly key: K;
  /** The node's params now, a Sorus computed, as its handle reads them; a refresh changes them. */
  declare readonly params: Computed<P>;
  /** The value the incarnation's acquire answered, fixed for the incarnation. */
  declare readonly result: A;
  /** The node's dependencies, each view pinned to the incarnation the acquire read. */
  protected declare readonly dependencies: Views;
  /** The node's operations, each answering an Effect, as a handle's do, pinned to the incarnation. */
  declare readonly operations: Operations;

  constructor() {
    const taken = building;
    building = undefined;
    if (taken === undefined) {
      throw new TypeError(
        "frond: a node class is constructed by its runtime, once per incarnation; take its handle"
      );
    }
    super(taken.realm);
    for (const field of [
      "name",
      "key",
      "params",
      "result",
      "dependencies",
      "operations",
    ] as const) {
      if (field === "dependencies" && taken.hideDependencies) {
        continue;
      }
      Object.defineProperty(this, field, { value: taken[field], enumerable: true });
    }
    if (taken.hideDependencies) {
      const { dependencies } = taken;
      const prototype: object = Object.create(Object.getPrototypeOf(this), {
        dependencies: { get: () => dependencies, configurable: true },
      });
      // React compares a real node's enumerable fields against the previous prop with `in`.
      // Hide the accessor from that check as well as enumeration so only a direct read reaches it.
      Object.setPrototypeOf(
        this,
        new Proxy(prototype, {
          has: (target, key) => key !== "dependencies" && Reflect.has(target, key),
        })
      );
    }
    scopes.set(this, taken.scope);
  }

  /**
   * Runs `finalizer` once, synchronously, as the incarnation's scope closes: on an evict, a
   * cascade, a failed construction, or the runtime's stop. Finalizers run last added first, before
   * the acquire's own. One added after the scope closed runs at once.
   */
  protected addFinalizer(finalizer: () => void): void {
    const scope = scopes.get(this);
    if (scope !== undefined) {
      Effect.runSync(Scope.addFinalizer(scope, Effect.sync(finalizer)));
    }
  }
}

/** A node class's constructor threw, so the acquire that answered its result failed. */
export class NodeConstructionFailed extends Data.TaggedError("NodeConstructionFailed")<{
  /** The node's declared name. */
  readonly node: string;
  /** What the constructor threw. */
  readonly cause: unknown;
}> {}

/**
 * Constructs `node` for one incarnation, synchronously, handing its base `fields`. A constructor
 * that throws fails with `NodeConstructionFailed`; the finalizers it added stay in the scope.
 */
export const construct = (
  node: new () => object,
  fields: Building
): Effect.Effect<object, NodeConstructionFailed> =>
  Effect.suspend(() => {
    building = fields;
    try {
      return Effect.succeed(new node());
    } catch (cause) {
      return Effect.fail(new NodeConstructionFailed({ node: fields.name, cause }));
    } finally {
      building = undefined;
    }
  });
