---
name: "frond-kernel"
description: "Use when changing or reviewing the Frond 1.0 cell machine, scheduler, or runtime interpreter in Frond."
when_to_use: "Load when a change touches packages/core/src/kernel/ or packages/core/src/runtime/, or posts an Intent or carries an Order."
---

# Frond kernel

The cell machine in `packages/core/src/kernel/` returns state and orders; the interpreter in
`packages/core/src/runtime/` carries out acquire, read, and close: `job.ts` steps the cell and hands
each order to the part that carries it out.
[Normal use](../../../docs/guarantees.md) is decided by the shape of the author's code, not
timing (`docs/decisions.md`, Guarantees). Add no guard, mark, flag, or special path for a repro
that is not normal-shaped. Before adding a state or a fence, look for the fix that removes one.

## Rules

### Cell and transitions

- **Change the cell through `step` alone.** It returns the next readonly `Cell` and its orders
  synchronously, leaving fibers, scopes, clocks, and I/O to the interpreter.
- **Put missing decisions in the step.** If the interpreter must invent a transition, change the
  kernel instead so the cell machine remains the authority.
- **Derive demand with `demandOf`.** Keep readiness waiters and the inbox separate because their
  sum determines demand and an extra counter could drift.
- **Enter readiness through `toReady` and emptiness through `toEmpty`.** A queued call must run
  before resting in `Ready`, and demand must acquire before resting in `Empty`.
- **Advance incarnation and job counts without reuse.** Acquire raises the incarnation, and each
  new job raises `jobs`.
- **Commit only an acquire's value.** A call's settle answers its callers and keeps the value; a
  result changes only in its own boxes.

### Admission, fences, and demand

- **Keep admission in `admit`.** It places or refuses calls immediately, while the lane runs one
  call at a time and releases the inbox only through its transitions.
- **Refuse stale work by its stamps.** Match `Settled` and `Closed` to their jobs.
- **Close an acquire when its last demand leaves; retain an undemanded ready value.** Withdrawal
  ends pending work, while a committed value remains available to later readers.

### Interpreter and cleanup

- **Carry orders in order, then write the projection once in Sorus `Realm.update`.** Bookkeeping must
  finish before watchers run so a throwing watcher cannot lose an ordered close.
- **Make result boxes anew in each acquire.** Frond fences its own writes, while a write to an
  ended incarnation's box reaches only that box and stays outside the state box update.
- **Close only when ordered and report completion with `Closed`.** Interrupt the acquire and
  close its scope before permitting another incarnation; `evict` answers once stepped, while
  `stop` waits for cleanup.
- **Cascade only over live links.** A link is one dependent incarnation that posted a read of the
  instance, whatever incarnation of it the read reached, and it holds until that dependent
  incarnation ends. `Cascade` evicts each live link, stamped with the dependent's incarnation, in
  the same Sorus `Realm.update` as the dependency's own state; a dependency's close waits for the close
  of every dependent linked before it began.
- **Report a `Run` that reaches no running lane as a defect.**

### Scheduler and answers

- **Post each job as one later dispatcher task.** The caller's Effect dispatcher supplies order;
  the scheduler has no queue, pump, or shutdown lifetime of its own.
- **Return caller continuations as outputs.** A read answer checks the cell in its answer job and
  resumes after that job returns, in the same task, before any newly posted job.
- **Report defects in their own tasks and finish each job's `done`.** An escaping throw could
  discard other dispatcher tasks, and completion must still run after a job or output throws.
- **Wait for named jobs and closes only.** Runtime-wide idle can be starved by an unrelated
  poster, so cleanup waits for the instance's own close fibers.
