---
name: "frond-effect"
description: "Use when changing or reviewing Effect ownership, context, interruption, errors, or ordering in Frond core."
when_to_use: "Load when a change touches Effect code in packages/core/src/, acquire requirements, scopes, finalizers, fibers, or the effect dependency."
---

# Frond Effect

The core exposes Effects and runs acquire bodies in the context captured when the runtime starts;
the kernel step and its interpreter remain synchronous.
[Normal use](../../../docs/guarantees.md) defines the supported lifetime and error guarantees.
Treat a miss there as a bug; do not add cleanup or interruption machinery solely for cases outside it.

## Rules

### Execution and context

- **Write each runtime operation on the Effect face.** Bridge a callback with `Effect.callback`
  and a foreign promise with `Effect.tryPromise`, keeping promise execution at the boundary.
- **Capture context at runtime creation and reuse it for acquire and cleanup.** The context of a
  later reader or stopper must not replace the app's services.
- **Keep acquire requirements within `Scope.Scope`.** `Context.Reference` adds no requirement;
  provide other services inside the body because `Node` refuses unmet service requirements.
- **Keep synchronous execution limited to synchronous bookkeeping.** A first read, call or refresh
  creates an instance synchronously with `Effect.runSyncWith`, while author code runs in a later
  fiber turn.

### Scopes, finalizers, and fibers

- **Own resources in the scope of the work that made them.** An acquire runs under
  `Scope.provide` of its incarnation's scope, whose finalizers finish when that incarnation closes
  or the runtime stops. An operation or refresh body runs under `Effect.scoped`, a scope of its
  call's own, whose finalizers finish as the body ends, before its callers are answered.
- **A change with no I/O is a method on the result.** It writes the result's boxes with
  `Realm.update`; an operation is for a change that runs Effects and needs the lane.
- **Track interpreter acquire and close fibers and yield before their bodies run.** The interpreter
  uses `Effect.runForkWith` in captured context and retains those fibers so author code cannot run
  on a job's stack and instance cleanup waits for its closes.
- **Interrupt only an unstarted acquire or call body synchronously.** A started one is interrupted
  in a fiber of its own so author interruption cleanup runs outside scheduler bookkeeping.
- **Share one shutdown across callers.** The first `stop` starts the shutdown in a fiber of its
  own and every `stop` awaits that fiber, so an interrupted caller cannot cancel the shutdown and
  no caller returns before the finalizers finish.
- **Report a finalizer defect and still finish the close.** Capture `Scope.close` with
  `Effect.exit`, report its cause through the scheduler, and post `Closed` so cleanup cannot leave
  the cell waiting forever.

### Errors and interruption

- **Keep caller interruption distinct from runtime answers.** A reader's callback cleanup posts
  `Withdraw` when interrupted; install it with `Demand` in the same synchronous registration so
  no interruption mask is needed.
- **Translate acquire exits at the interpreter boundary.** An interruption-only cause becomes
  the kernel's `Interrupted`; other failed exits use `Cause.squash`, and reads expose the existing
  `ReadError` union through `Effect.fail` rather than throwing.

### Ordering and dependencies

- **Wait on state completion rather than elapsed time.** Dispatcher tasks, job completion, and
  close fibers establish order; the initial `Effect.yieldNow` separates stacks rather than waiting
  for another operation to finish.
- **Check the installed Effect source before changing runtime primitives.** `package.json` pins
  the dependency exactly, and ownership decisions must follow that implementation. Effect's own
  guide for that version is `node_modules/effect/AGENTS.md`, with topics in
  `node_modules/effect/ai-docs/`.

Biome and its grit plugins enforce the workspace's syntax and import checks.
