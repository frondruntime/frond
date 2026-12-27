// What a hub may do to an attached runtime: evict, retry, mark stale, refresh, or call an operation
// on one instance, each through the instance's handle, as the app's own code would; open an
// instance of an offered class at a key, reading it; or run an offered workflow. Nothing is offered
// unless the app names the node classes and the workflows a hub may act on at attach, and only
// those: an instance of any other class, or any other workflow, is refused. The params, the key and
// the input come from the hub as JSON. An input whose operation or workflow declares a schema is
// decoded from JSON with that schema first, and a mismatch is refused before anything runs; the
// rest the runtime checks as it checks any caller's.
//
// The catalog lists what was offered, each operation's and workflow's input as JSON Schema of its
// schema's JSON side, the side the hub sends, or `"unknown"` where none was declared or the schema
// has no JSON form. A hub names a class or a workflow it opens or runs by its declared name, so a
// name two offered classes, or two offered workflows, declare is refused as ambiguous.
//
// An instance is found by its node's name and its key text in `runtime.inspect()`, its class
// through `nodeAt`, which answers the one class the runtime claimed that name for, and its handle
// by that class and its key, so the action reaches the instance the hub read even when the app
// offered another class that declares the same name. An action answers
// once it ended: an evict, a retry and a mark once stepped, a call and a refresh once settled. A
// failure or a defect answers with what it was, encoded, and the id of the report the runtime
// filed for it, when there is one.
import { Frond } from "@frondruntime/core";
import { keyText, nodeAt, nodeName, operationInputs } from "@frondruntime/core/adapter";
import { Cause, Effect, Exit, Schema } from "effect";
import type { EncodeOptions } from "./encoder";
import { encodeAt } from "./policy";
import type { Action, ActionOutcome, Catalog, InputShape, Refusal, ValuePolicy } from "./protocol";

/** Any class `Frond.Node` made, whatever its types, as an app offers it at attach. */
export type AnyNodeClass = Parameters<typeof nodeName>[0] & Parameters<typeof operationInputs>[0];

/**
 * Any workflow `Frond.Workflow.define` made, whatever its types, as an app offers it at attach:
 * read only for its name and schema, since an input's type fixes the schema's exactly.
 */
export interface AnyWorkflow {
  readonly _tag: "Workflow";
  readonly name: string;
  readonly input?: Schema.Top;
}

type InputSchema = Frond.InputSchema;

// How an input from the hub reaches a body: decoded from JSON with its schema, or, with no schema
// or one with no JSON form, as it came. `undefined` when it does not decode.
type Decoder = (input: unknown) => Exit.Exit<unknown, unknown>;

const asIs: Decoder = (input) => Exit.succeed(input);

const decoderOf = (schema: InputSchema | undefined): Decoder => {
  if (schema === undefined) {
    return asIs;
  }
  try {
    return Schema.decodeUnknownExit(Schema.toCodecJson(schema));
  } catch {
    return asIs;
  }
};

const shapeOf = (schema: InputSchema | undefined): InputShape => {
  if (schema === undefined) {
    return "unknown";
  }
  try {
    // A JSON Schema document is plain JSON: a round trip keeps nothing that would not cross.
    return JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema)));
  } catch {
    return "unknown";
  }
};

// A handle as an action reaches it, whatever its node declared.
interface ErasedHandle {
  readonly evict: Effect.Effect<void>;
  readonly retry: Effect.Effect<void>;
  readonly operations: Readonly<
    Record<string, (input?: unknown) => Effect.Effect<unknown, unknown>>
  >;
  readonly read: Effect.Effect<unknown, unknown>;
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
  /** The classes and the workflows offered, each with what it takes. */
  readonly catalog: Catalog;
  /** Runs `action` and answers how it ended. Never fails. */
  readonly run: (action: Action) => Effect.Effect<ActionOutcome>;
}

/** The actions on `runtime` over the `nodes` and `workflows` offered, answering values at `policy`. */
export const makeActions = (
  runtime: Frond.Runtime,
  nodes: ReadonlyArray<AnyNodeClass>,
  workflows: ReadonlyArray<AnyWorkflow>,
  policy: ValuePolicy,
  encoding: EncodeOptions
): Actions => {
  const classes = [...new Set(nodes)];
  const offered = new Set<unknown>(classes);
  const names = [...new Set(classes.map(nodeName))];
  const handleOf = runtime.handle as unknown as ErasedHandleOf;
  const runWorkflow = runtime.workflow as unknown as (
    workflow: AnyWorkflow,
    input?: unknown
  ) => Effect.Effect<unknown, unknown>;
  const offeredWorkflows = [...new Set(workflows)];
  const workflowNames = offeredWorkflows.map((workflow) => workflow.name);

  // Each offered class's operations' decoders, read once, by class and operation name.
  const decoders = new Map(
    classes.map((node) => [
      node as unknown,
      new Map([...operationInputs(node)].map(([name, schema]) => [name, decoderOf(schema)])),
    ])
  );
  const workflowDecoders = new Map(
    offeredWorkflows.map((workflow) => [
      workflow,
      decoderOf(workflow.input as InputSchema | undefined),
    ])
  );
  const catalog: Catalog = {
    nodes: classes.map((node) => ({
      name: nodeName(node),
      operations: [...operationInputs(node)].map(([name, schema]) => ({
        name,
        input: shapeOf(schema),
      })),
    })),
    workflows: offeredWorkflows.map((workflow) => ({
      name: workflow.name,
      input: shapeOf(workflow.input as InputSchema | undefined),
    })),
  };

  // Decodes the input an action carries, absent as `undefined`, then hands it to `use`.
  const decoded = (
    decode: Decoder,
    action: { readonly input?: unknown },
    what: string,
    use: (input: unknown) => Effect.Effect<ActionOutcome>
  ): Effect.Effect<ActionOutcome> => {
    const exit = decode(action.input);
    return Exit.isSuccess(exit)
      ? use(exit.value)
      : Effect.succeed(
          refused(
            "InputRefused",
            `The input does not fit ${what}'s schema: ${String(Cause.squash(exit.cause))}. ` +
              "Call list_actions for the JSON it takes."
          )
        );
  };

  const openNode = (
    action: Extract<Action, { _tag: "OpenNode" }>
  ): Effect.Effect<ActionOutcome> => {
    // The class the runtime claimed the name for, when it claimed it; else the one offered class
    // that declares it.
    const claimed = nodeAt(runtime, action.node);
    const named = classes.filter((each) => nodeName(each) === action.node);
    if (claimed !== undefined ? !offered.has(claimed) : named.length === 0) {
      return Effect.succeed(
        refused(
          "NodeNotOffered",
          `The app did not offer a class of node ${action.node} at attach; it offered ` +
            `${names.join(", ") || "none"}.`
        )
      );
    }
    if (claimed === undefined && named.length > 1) {
      return Effect.succeed(
        refused(
          "AmbiguousName",
          `The app offered ${named.length} classes that declare node ${action.node}, so the hub ` +
            "cannot name one: open an instance from the app's own code first."
        )
      );
    }
    const node = (claimed ?? named[0]) as AnyNodeClass;
    // A key that is not plain data, or one given to a singleton, throws as it would in the app's
    // own call, and answers as the read's failure.
    const opened = Effect.suspend(() => {
      const text = action.key === undefined ? "" : keyText(action.key);
      return Effect.map(handleOf(node, action.key).read, (instance) => ({
        keyText: text,
        result: Reflect.get(Object(instance), "result"),
      }));
    });
    return Effect.map(Effect.exit(opened), (exit): ActionOutcome => {
      if (Exit.isSuccess(exit)) {
        return { _tag: "Success", value: encodeAt(policy, exit.value, encoding) };
      }
      const thrown = Cause.squash(exit.cause);
      return {
        _tag: "Failure",
        error: encodeAt(policy, thrown, encoding),
        report: Frond.Report.from(thrown)?.id ?? null,
      };
    });
  };

  const runOffered = (
    action: Extract<Action, { _tag: "RunWorkflow" }>
  ): Effect.Effect<ActionOutcome> => {
    const named = offeredWorkflows.filter((each) => each.name === action.workflow);
    const [workflow] = named;
    if (workflow === undefined) {
      return Effect.succeed(
        refused(
          "WorkflowNotOffered",
          `The app did not offer workflow ${action.workflow} at attach; it offered ` +
            `${workflowNames.join(", ") || "none"}.`
        )
      );
    }
    if (named.length > 1) {
      return Effect.succeed(
        refused(
          "AmbiguousName",
          `The app offered ${named.length} workflows named ${action.workflow}, so the hub ` +
            "cannot name one."
        )
      );
    }
    return decoded(
      workflowDecoders.get(workflow) ?? asIs,
      action,
      `workflow ${workflow.name}`,
      (input) => settled(runWorkflow(workflow, input), false)
    );
  };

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
      if (offered.size === 0 && offeredWorkflows.length === 0) {
        return Effect.succeed(
          refused(
            "ActionsOff",
            "The app offered no node classes and no workflows at attach, so a hub may not act " +
              "on it. Pass `actions: { nodes: [...], workflows: [...] }` to the attachment to " +
              "offer some."
          )
        );
      }
      if (action._tag === "OpenNode") {
        return openNode(action);
      }
      if (action._tag === "RunWorkflow") {
        return runOffered(action);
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
          const decode = decoders.get(node)?.get(action.operation) ?? asIs;
          // An input with no schema keeps how it came, absent or not, as before schemas.
          if (decode === asIs) {
            return settled("input" in action ? call(action.input) : call(), false);
          }
          return decoded(decode, action, `operation ${action.operation}`, (input) =>
            settled(call(input), false)
          );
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

  return { offered: names, catalog, run };
};
