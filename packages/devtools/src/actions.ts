// What a hub may do to an attached runtime: evict, retry, mark stale, refresh, or call an operation
// on one instance, each through the instance's handle, as the app's own code would. Nothing is
// offered unless the app names the node classes a hub may act on at attach, and only those: an
// instance of any other class is refused. The params and the input come from the hub as JSON,
// and the runtime checks them as it checks any caller's.
//
// An instance is found by its node's name and its key text in `runtime.inspect()`, its class
// through `nodeAt`, which answers the one class the runtime claimed that name for, and its handle
// by that class and its key, so the action reaches the instance the hub read even when the app
// offered another class that declares the same name. An action answers
// once it ended: an evict, a retry and a mark once stepped, a call and a refresh once settled. A
// failure or a defect answers with what it was, encoded, and the id of the report the runtime
// filed for it, when there is one.
import { Frond } from "@frondruntime/core";
import { nodeAt, nodeName } from "@frondruntime/core/adapter";
import { Cause, Effect, Exit } from "effect";
import type { EncodeOptions } from "./encoder";
import { encodeAt } from "./policy";
import type { Action, ActionOutcome, Refusal, ValuePolicy } from "./protocol";

/** Any class `Frond.Node` made, whatever its types, as an app offers it at attach. */
export type AnyNodeClass = Parameters<typeof nodeName>[0];

// A handle as an action reaches it, whatever its node declared.
interface ErasedHandle {
  readonly evict: Effect.Effect<void>;
  readonly retry: Effect.Effect<void>;
  readonly operations: Readonly<
    Record<string, (input?: unknown) => Effect.Effect<unknown, unknown>>
  >;
  readonly validity: { readonly invalidate?: Effect.Effect<void> };
  readonly refresh?: (params?: unknown) => Effect.Effect<void, unknown>;
}

type ErasedHandleOf = (node: AnyNodeClass, key?: unknown) => ErasedHandle;

const refused = (reason: Refusal, message: string): ActionOutcome => ({
  _tag: "Refused",
  reason,
  message,
});

/** Acts on runtimes for one attachment; see the module comment. */
export interface Actions {
  /** The declared names of the classes offered, in the order given. */
  readonly offered: ReadonlyArray<string>;
  /** Runs `action` and answers how it ended. Never fails. */
  readonly run: (action: Action) => Effect.Effect<ActionOutcome>;
}

/** The actions on `runtime` over the `nodes` offered, answering values at `policy`. */
export const makeActions = (
  runtime: Frond.Runtime,
  nodes: ReadonlyArray<AnyNodeClass>,
  policy: ValuePolicy,
  encoding: EncodeOptions
): Actions => {
  const offered = new Set<unknown>(nodes);
  const names = [...new Set(nodes.map(nodeName))];
  const handleOf = runtime.handle as unknown as ErasedHandleOf;

  const settled = (work: Effect.Effect<unknown, unknown>, done: boolean) =>
    Effect.map(Effect.exit(work), (exit): ActionOutcome => {
      if (Exit.isSuccess(exit)) {
        return done
          ? { _tag: "Done" }
          : { _tag: "Success", value: encodeAt(policy, exit.value, encoding) };
      }
      const thrown = Cause.squash(exit.cause);
      return {
        _tag: "Failure",
        error: encodeAt(policy, thrown, encoding),
        report: Frond.Report.from(thrown)?.id ?? null,
      };
    });

  const run = (action: Action): Effect.Effect<ActionOutcome> =>
    Effect.suspend(() => {
      if (offered.size === 0) {
        return Effect.succeed(
          refused(
            "ActionsOff",
            "The app offered no node classes at attach, so a hub may not act on it. Pass " +
              "`actions: { nodes: [...] }` to the attachment to offer some."
          )
        );
      }
      const entry = runtime
        .inspect()
        .find((each) => each.node === action.node && each.keyText === action.keyText);
      if (entry === undefined) {
        return Effect.succeed(
          refused(
            "InstanceNotFound",
            `The runtime has no instance of node ${action.node} with key text ` +
              `${JSON.stringify(action.keyText)}: read the state again.`
          )
        );
      }
      const node = nodeAt(runtime, entry.node);
      if (node === undefined || !offered.has(node)) {
        return Effect.succeed(
          refused(
            "NodeNotOffered",
            `The app did not offer the class of node ${entry.node} at attach; it offered ` +
              `${names.join(", ")}.`
          )
        );
      }
      const handle = handleOf(node as AnyNodeClass, entry.key);
      switch (action._tag) {
        case "Evict":
          return settled(handle.evict, true);
        case "Retry":
          return settled(handle.retry, true);
        case "Invalidate": {
          const { invalidate } = handle.validity;
          return invalidate === undefined
            ? Effect.succeed(
                refused(
                  "StaticValidity",
                  `Node ${entry.node}'s validity is static, so it never goes stale.`
                )
              )
            : settled(invalidate, true);
        }
        case "Refresh": {
          const { refresh } = handle;
          if (refresh === undefined) {
            return Effect.succeed(refused("NoRefresh", `Node ${entry.node} declares no refresh.`));
          }
          return settled("params" in action ? refresh(action.params) : refresh(), false);
        }
        case "Call": {
          const call = Object.prototype.hasOwnProperty.call(handle.operations, action.operation)
            ? handle.operations[action.operation]
            : undefined;
          if (call === undefined) {
            return Effect.succeed(
              refused(
                "OperationNotFound",
                `Node ${entry.node} has no operation ${action.operation}; it has ` +
                  `${Object.keys(handle.operations).join(", ") || "none"}.`
              )
            );
          }
          return settled("input" in action ? call(action.input) : call(), false);
        }
      }
    }).pipe(
      // A throw outside any handle's Effect, such as a key the runtime refuses, ends as a failure.
      Effect.catchDefect((defect) =>
        Effect.succeed<ActionOutcome>({
          _tag: "Failure",
          error: encodeAt(policy, defect, encoding),
          report: null,
        })
      )
    );

  return { offered: names, run };
};
