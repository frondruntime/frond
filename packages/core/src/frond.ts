// The `Frond` namespace: everything a consumer imports from `@frondruntime/core`.
import * as channel from "./channel";
import * as outcome from "./outcome";
import { replace } from "./replacement";
import * as report from "./report";
import * as result from "./result";
import type { ReadError } from "./runtime/answer";
import * as runtime from "./runtime/runtime";
import * as sensitive from "./sensitive";
import * as workflow from "./workflow";

export type { Publish, Subscribe, SubscribeOptions } from "./channel";
export type { DependencyView, DependencyViews, KeyedDependency, ViewOf } from "./dependency";
export {
  Dependency,
  DependencyCycle,
  DependencyFailed,
  declareDependencies as Dependencies,
} from "./dependency";
export type { RecoverEnd, RuntimeEvent, Sink, WorkEnd } from "./event";
/**
 * How a failure is classified for its report: `Frond.Failure.Tagged` and
 * `Frond.Failure.SchemaTagged` for an app's errors, `Frond.Failure.classify` around a call.
 */
export * as Failure from "./failure";
export type {
  ExactGivenKey,
  ExactKey,
  ExactKeyArguments,
  KeyArguments,
  KeyType,
  PlainData,
} from "./key";
export { Key } from "./key";
export type { LiveContext } from "./live";
export { Live } from "./live";
export type {
  AcquireOptions,
  KeyOf,
  NodeBehavior,
  NodeClass,
  NodeContext,
  NodeDeclaration,
  OperationInput,
  OperationOutput,
  OperationsOf,
  ResultOf,
} from "./node";
export { Acquire, Node } from "./node";
export { NodeBase, NodeConstructionFailed } from "./nodeBase";
export { metaOf } from "./nodeMeta";
export type {
  Admission,
  DeclaredOutsideItsNode,
  OperationContext,
  OperationOptions,
} from "./operation";
export { Operation } from "./operation";
export { Params } from "./params";
export { fromPromise, PromiseError, runEffect } from "./promise";
export type {
  RefreshCall,
  RefreshContext,
  RefreshOptions,
  RefreshState,
} from "./refresh";
export { Refresh } from "./refresh";
export type { Defined as Replaceable, Fits as ReplacementFits } from "./replacement";
export type { ResultType } from "./result";
export type { ReadError } from "./runtime/answer";
export type { Inspected, Inspection } from "./runtime/inspection";
export type { Projection as State } from "./runtime/projection";
export type { Handle, Replacement, RuntimeOptions } from "./runtime/runtime";
export type { Bound, Timeout } from "./timeout";
export { TimedOut, timeout } from "./timeout";
export type {
  OperationValidity,
  ResultValidity,
  Validity,
  ValidityCause,
  ValidityPolicy,
  ValidityState,
} from "./validity";
export type { WorkflowSpec } from "./workflow";

/**
 * Starts and types a runtime: `yield* Frond.Runtime.start({ realm, closeTimeout })`.
 * `Frond.Runtime.replace(Original, Fake)` runs a fake of the same shape in an original's place for
 * a runtime started with it in `replace`, as for a demo or offline mode.
 */
export const Runtime = { start: runtime.start, replace } as const;
export type Runtime = runtime.Runtime;

/** The type of the value a node's acquire answers: `result: Frond.Result.type<R>()`. */
export const Result = { type: result.type } as const;

/** A channel of the runtime, told apart by object: `Frond.Channel.define<A>(name)`. */
export const Channel = { define: channel.define } as const;
export type Channel<A> = channel.Channel<A>;

/**
 * How work ended, as a value: `Frond.Outcome.getOrThrow` turns one into its value or a throw, and
 * `Frond.Outcome.all` collects several into one.
 */
export const Outcome = { getOrThrow: outcome.getOrThrow, all: outcome.all } as const;
export type Outcome<A, E> = outcome.Outcome<A, E>;

/**
 * A failure report, found from an answer and exported with no vendor code:
 * `Frond.Report.from(answer)`, `toError(report)`, `tags(report)`.
 */
export const Report = { from: report.from, toError: report.toError, tags: report.tags } as const;
export type Report = report.Report;
export type { CauseEntry, ExportOptions, Reporter, Scrub, WorkKind } from "./report";

/** A value sealed so it prints redacted: `seal`, `unseal` where it is used, `wipe`, `isSealed`. */
export const Sensitive = {
  seal: sensitive.seal,
  unseal: sensitive.unseal,
  wipe: sensitive.wipe,
  isSealed: sensitive.isSealed,
} as const;
export type Sensitive<T> = sensitive.Sensitive<T>;

/** Work over several nodes in steps, one run at a time: `Frond.Workflow.define({ ... })`. */
export const Workflow = { define: workflow.define } as const;
export type Workflow<A, F extends ReadError = never, I = undefined> = workflow.Workflow<A, F, I>;
