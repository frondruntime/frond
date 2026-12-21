// A replacement runs a fake class's bodies for an original class, for a test or for an app's demo
// or offline mode. The original stays the instance's identity: its handle, its dependents and its
// `DependencyFailed` name the original, and the fake keeps the original's name and key text. A fake
// declares no dependencies of its own, so the type check refuses it for an original whose instance
// exposes some: a read of them through the original's handle would find nothing there.
import { type Definition, definitionKey, type NodeClass } from "./node";
import type { NodeBase } from "./nodeBase";
import type { Operation, Shaped } from "./operation";
import { type Handle, type Replacement, replacementKey } from "./runtime/runtime";

/** A class as a replacement reads it: its definition, whatever it declared. */
export interface Defined {
  readonly [definitionKey]: Definition<unknown, unknown>;
}

/** `true` only when the two types are identical; `any` is the same only as `any`. */
type Same<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/** Each operation's input and output, without the views its body reads. */
type OperationShapes<Ops> = {
  readonly [Name in keyof Ops]: Shaped<Ops[Name]> extends Operation<
    infer _A,
    infer Input,
    infer Output,
    infer _Failure,
    infer _Views,
    infer _K,
    infer _P,
    infer _V
  >
    ? readonly [Input, Output]
    : never;
};

type InstanceOf<Node> = Node extends new () => infer I ? I : never;
type DependenciesOf<Node> = InstanceOf<Node> extends { readonly dependencies: infer D } ? D : never;

// The members a node class declares beyond its base's, which a fake's class must declare too.
type Members<I> = Omit<I, keyof NodeBase>;

/** Why a fake does not fit its original, in the place of the fake's type. */
interface Misfit<Reason extends string> {
  readonly "frond: the fake does not fit the original": Reason;
}

// Why one original does not take one fake, or `never` when it does. A union of classes distributes,
// so each pair of members is checked.
type Misfits<Original, Fake> =
  Original extends NodeClass<infer A, infer E, infer Ops, infer K, infer P, infer R, infer V>
    ? Fake extends NodeClass<
        infer FakeA,
        infer FakeE,
        infer FakeOps,
        infer FakeK,
        infer FakeP,
        infer FakeR,
        infer FakeV
      >
      ? Same<A, FakeA> extends false
        ? Misfit<"the result differs">
        : Same<K, FakeK> extends false
          ? Misfit<"the key differs">
          : Same<P, FakeP> extends false
            ? Misfit<"the params differ">
            : Same<OperationShapes<Ops>, OperationShapes<FakeOps>> extends false
              ? Misfit<"the operations differ">
              : Same<
                    [R] extends [undefined] ? false : true,
                    [FakeR] extends [undefined] ? false : true
                  > extends false
                ? Misfit<"one refreshes and the other does not">
                : [Handle<FakeA, FakeE, FakeOps, FakeP, FakeR, FakeV>] extends [
                      Handle<A, E, Ops, P, R, V>,
                    ]
                  ? [InstanceOf<Fake>] extends [Members<InstanceOf<Original>>]
                    ? [DependenciesOf<Fake>] extends [DependenciesOf<Original>]
                      ? never
                      : Misfit<"it takes no dependencies and the original's class exposes some">
                    : Misfit<"its class lacks a member the original's declares">
                  : Misfit<"its handle does not serve where the original's does">
      : Misfit<"it is not a node class">
    : Misfit<"the original is not a node class">;

/**
 * `unknown` when the fake fits: the same result, key and params, the same operations with the same
 * inputs and outputs, a refresh exactly when the original has one, and a handle that serves
 * wherever the original's does, so its failures are the same or narrower and it can be marked
 * stale wherever the original can. Its class declares every member the original's declares, since
 * a handle of the original answers the fake's instance. That instance's `dependencies` must hold
 * what the original's type says they do, and a fake takes none, so an original that declares
 * dependencies takes no fake. A union fits only when every member does.
 */
export type Fits<Original, Fake> = [Misfits<Original, Fake>] extends [never]
  ? unknown
  : Misfits<Original, Fake>;

/**
 * The definition a replaced class runs: the fake's bodies under the original's name and key text,
 * so a key names the same instance and a failure names the original.
 */
export const replacing = (node: Defined, fake: Defined): Definition<unknown, unknown> => {
  const original = node[definitionKey];
  return {
    ...fake[definitionKey],
    name: original.name,
    key: original.key,
    constructs: fake as unknown as new () => object,
  };
};

/**
 * Replaces a node class with a fake of the same shape for one runtime started with it in
 * `replace`. Throws a `TypeError` when the fake declares dependencies.
 */
export const replace = <Original extends Defined, Fake extends Defined>(
  node: Original,
  fake: Fake & Fits<Original, Fake>
): Replacement => {
  const declared = fake[definitionKey];
  if (declared.dependencies !== undefined) {
    throw new TypeError(
      `frond: the fake ${declared.name} declares dependencies; a fake takes none of its own`
    );
  }
  return { [replacementKey]: { node, definition: replacing(node, fake) } };
};
