---
name: "frond-testing"
description: "Use when adding or reviewing Frond 1.0 kernel tests, runtime tests, seeded model operations, or regression reproductions in Frond."
when_to_use: "Load when a change touches packages/core/test/, changes a kernel transition or runtime behavior, or produces a review reproduction."
---

# Frond testing

Tests in `packages/core/test/` use `bun:test` for pure kernel transitions and the runtime that
interprets them, with seeded tests for answers and runtime interleavings.
A test's author code is [normal-shaped](../../../docs/guarantees.md) (`docs/decisions.md`,
Guarantees). Add no test for an edge or for a parked edge's doc sentence. Add only normal-shaped
operations to the seeded model: it is the executable boundary of normal use.

## Rules

### Admission and placement

- **Name the supported behavior or kernel transition the case proves.** Match the behavior named
  in the guarantees or the cell machine rather than importing obligations from an older build.
- **Write the failing reproduction before changing behavior.** A confirmed review bug becomes a
  regression test before its fix, and a bug the model missed also becomes a model operation.
- **Test pure transitions as data.** Extend `packages/core/test/kernel/cell.test.ts` with the
  starting cell, intent, expected next cell, and orders in order; use the adjacent admission and
  answer tests for those kernel contracts.
- **Test interpretation and consumer behavior in their existing runtime files.**
  `packages/core/test/runtime/acquire.test.ts` exercises instances, while
  `packages/core/test/runtime/runtime.test.ts` exercises nodes and handles; relative source imports
  provide the host and probes these tests need.
- **Keep type refusals beside accepted bodies.** The contracts in
  `packages/core/test/runtime/runtime.test.ts` check acquire requirements and body forms alongside
  examples that compile, so a runtime assertion is not needed for compiler behavior.

### Seeded coverage

- **Extend the model before a runtime change.** Add the operations and probes in `packages/core/test/runtime/model.test.ts` to reach the change; when
  interpretation needs an unstated decision, change the step so the kernel states it.
- **Keep seeded failures replayable and liveness bounded.** Preserve seed reporting and explicit
  turn bounds, checking answers, scope release, handle identity, post-stop behavior, reporter
  failures, and reader continuations outside job stacks.
- **Check kernel answer ownership across interleavings.**
  `packages/core/test/kernel/answers.test.ts` tracks issued recipients and jobs to prove each
  answer arrives once and an interrupt or stop order is not repeated.

### Determinism and lifetime

- **Create fresh hosts and finish their cleanup in each test.** Instance tests close their owning
  scope and runtime tests await `stop`, then inspect the collected scheduler defects.
- **Gate race points with `Deferred` and wait for the completion being asserted.** An evict
  acknowledges its intent before cleanup ends, so await the finalizer signal when testing release;
  bounded scheduler turns can probe fairness but do not prove cleanup finished.
- **Use virtual time for delays.** Import `TestClock` from `effect/testing` and create the
  scheduler inside `TestClock.layer()` so clock adjustment tracks all jobs posted by the wake;
  let the acquire reach its sleep before advancing time.
- **Assert the precise failure or interruption.** Inspect `Exit`, the tagged error, or
  `Cause.hasInterruptsOnly` as appropriate because a runtime `Interrupted` answer and an interrupted
  reader fiber are different results.

### Verification

- **Use the existing Bun gate.** Run a focused `bun --conditions=source test packages/core/test`
  when useful and finish with `bun run check`, which includes lint, typecheck, and tests; report
  only checks that ran after the relevant edits.
