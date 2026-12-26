// The cell's step as a table: one case per row id in the kernel's concept files (`demand.ts`,
// `lane.ts`, `close.ts`), including P1 and P2. Each case is a state, an intent, and what the next
// state and the orders must be.
import { describe, expect, test } from "bun:test";
import type { InterruptReason } from "../../src/interruption/interruptReason";
import {
  type Call,
  type Cell,
  type Exit,
  emptyCell,
  type Intent,
  type Mint,
  type Order,
  type Phase,
  type Releasing,
  step,
  type Word,
} from "../../src/kernel/cell";
import { demandOf } from "../../src/kernel/demand";
import { landedAt, type Validity } from "../../src/kernel/validity";
import { noWaiters, waitersOf } from "../../src/kernel/waiters";

const valued = landedAt(0);

const call = (id: number, name = "a"): Call => ({
  id,
  name,
  text: `${id}`,
  input: undefined,
  admission: "queue",
  callers: waitersOf(id),
  superseded: false,
  invalidates: false,
  kind: "operation",
});
// The step takes each job id from the runtime's counter. A test's counter starts past every id its
// cell could have taken: each incarnation's acquire took one, and each job on the phase its own.
const counting = (cell: Cell): Mint => {
  const { phase } = cell;
  const taken = [cell.incarnation];
  if ("job" in phase) {
    taken.push(phase.job);
  }
  if (phase._tag === "Failed" && phase.closing !== undefined) {
    taken.push(phase.closing);
  }
  if ((phase._tag === "Closing" || phase._tag === "Disposed") && phase.releasing !== undefined) {
    taken.push(phase.releasing.job, phase.releasing.close);
  }
  let last = Math.max(...taken);
  return () => {
    last += 1;
    return last;
  };
};
const at = <CellPhase extends Phase>(
  cell: Partial<Cell> & { readonly phase: CellPhase }
): Cell & { readonly phase: CellPhase } => ({ ...emptyCell, ...cell });
const acquiring = at({
  phase: { _tag: "Acquiring", job: 1, waiters: noWaiters, inbox: [] },
  incarnation: 1,
});
const ready = at({
  phase: { _tag: "Ready", value: 1, ...valued },
  incarnation: 1,
});
const failed = at({ phase: { _tag: "Failed", failure: "boom" }, incarnation: 1 });
const running = at({
  phase: { _tag: "Running", value: 1, job: 2, call: call(7), inbox: [], ...valued, ran: 0 },
  incarnation: 1,
});
const runningPhase = running.phase;
const closing = at({
  phase: { _tag: "Closing", job: 2, waiters: noWaiters, inbox: [] },
  incarnation: 1,
});
const closingFailed = at({
  phase: { _tag: "Failed", failure: "boom", closing: 2 },
  incarnation: 1,
});
const disposed = at({ phase: { _tag: "Disposed" } });
const releasingAt = (
  job: number,
  callers: ReadonlyArray<number>,
  reason: InterruptReason,
  close: number
): Releasing => ({ job, callers: waitersOf(...callers), reason, close });
// The running call 7, on job 2, evicted: its close is job 2 here, so a `Closed` of 2 is its own.
const releasingClosing = at({
  phase: { ...closing.phase, releasing: releasingAt(2, [7], "Evicted", 2) },
  incarnation: 1,
});
const success = (value: unknown) => ({ _tag: "Success" as const, value, exit: value });
// R32, R4f, R11: a failure is decided by the transition that answers it, not read when the waiter
// resumes, so a Retry that lands before the resumption does not turn it into an eviction.
const failure = (to: number, value: unknown = "boom"): Order => ({
  _tag: "AnswerWaiter",
  to,
  answer: { _tag: "Failure", failure: value },
});
const read = (to: number, incarnation = 1): Order => ({
  _tag: "AnswerWaiter",
  to,
  answer: { _tag: "Read", incarnation },
});
const interrupted = (to: number, reason: InterruptReason): Order => ({
  _tag: "AnswerWaiter",
  to,
  answer: { _tag: "Interrupted", reason },
});
// A call's callers are answered apart from the waiters, so each hears only what it can take.
const callFailure = (to: number, value: unknown = "boom"): Order => ({
  _tag: "AnswerCallers",
  to: [to],
  answer: { _tag: "Failure", failure: value },
});
const callInterrupted = (to: number, reason: InterruptReason): Order => ({
  _tag: "AnswerCallers",
  to: [to],
  answer: { _tag: "Interrupted", reason },
});
const callExit = (to: number, exit: unknown): Order => ({
  _tag: "AnswerCallers",
  to: [to],
  answer: { _tag: "Exit", exit },
});
// The incarnation's end and a commit are orders, so the interpreter publishes them in the order the
// step made them.
const ended = (reason: InterruptReason = "Evicted"): Order => ({ _tag: "Ended", reason });
const committed: Order = { _tag: "Committed" };
// A value stale from 5, and one whose refresh then failed at 6.
const staleFrom5 = { _tag: "Stale", at: 5 } as const;
const heldFrom6 = { _tag: "Held", at: 5, heldAt: 6 } as const;
const readyWith = (validity: Validity, marks = 0, incarnation = 1) =>
  at({ phase: { _tag: "Ready", value: 1, validity, marks }, incarnation });
// The running call 7 on job 2, a refresh or an operation, valued as given, ordered at `ran` marks.
const runningWith = (
  kind: Call["kind"],
  validity: Validity,
  marks = 0,
  ran = marks,
  overrides: Partial<Call> = {}
) =>
  at({
    phase: {
      _tag: "Running",
      value: 1,
      job: 2,
      call: { ...call(7), kind, ...overrides },
      inbox: [],
      validity,
      marks,
      ran,
    },
    incarnation: 1,
  });
const readyAs = (validity: Validity, marks = 0): Partial<Cell> => ({
  phase: { _tag: "Ready", value: 1, validity, marks },
});
const settledAt9 = (exit: Exit, word?: Word): Intent =>
  word === undefined
    ? { _tag: "Settled", at: 9, job: 2, exit }
    : { _tag: "Settled", at: 9, job: 2, exit, word };
const current = (from: number) => ({ _tag: "Current", from }) as const;
const failedWith = { _tag: "Failure", failure: "f", exit: "f" } as const;
const invalidateWord: Word = { _tag: "Invalidate" };

type Row = readonly [string, Cell, Intent, Partial<Cell>, ReadonlyArray<Order>];

const rows: ReadonlyArray<Row> = [
  [
    "R1+P2 Empty + Demand → Acquiring",
    emptyCell,
    { _tag: "Demand", waiter: 1 },
    { phase: { _tag: "Acquiring", job: 1, inbox: [], waiters: waitersOf(1) }, incarnation: 1 },
    [{ _tag: "Acquire", job: 1 }],
  ],
  [
    "R2 Acquiring + Demand joins the attempt",
    acquiring,
    { _tag: "Demand", waiter: 2 },
    { phase: { ...acquiring.phase, waiters: waitersOf(2) } },
    [],
  ],
  [
    "R4 Closing + Demand waits for the close",
    closing,
    { _tag: "Demand", waiter: 1 },
    { phase: { ...closing.phase, waiters: waitersOf(1) } },
    [],
  ],
  [
    "R4f Failed{closing} + Demand reads the failure now",
    closingFailed,
    { _tag: "Demand", waiter: 1 },
    { phase: closingFailed.phase },
    [failure(1)],
  ],
  [
    "R5 Disposed + Demand → Stopped",
    disposed,
    { _tag: "Demand", waiter: 1 },
    {},
    [interrupted(1, "Stopped")],
  ],
  [
    "R6 Ready + Demand reads",
    ready,
    { _tag: "Demand", waiter: 1 },
    { phase: ready.phase },
    [read(1)],
  ],
  [
    "R6 Running + Demand reads, the call kept",
    running,
    { _tag: "Demand", waiter: 1 },
    { phase: running.phase },
    [read(1)],
  ],
  [
    "R6f Failed + Demand answers the failure",
    failed,
    { _tag: "Demand", waiter: 1 },
    {},
    [failure(1)],
  ],
  [
    "R10 Disposed + Call → Stopped",
    disposed,
    { _tag: "Call", call: call(3) },
    { phase: disposed.phase },
    [callInterrupted(3, "Stopped")],
  ],
  [
    "R11 Failed + Call reads the failure",
    failed,
    { _tag: "Call", call: call(3) },
    { phase: failed.phase },
    [callFailure(3)],
  ],
  [
    "R11 Failed{closing} + Call reads the failure",
    closingFailed,
    { _tag: "Call", call: call(3) },
    { phase: closingFailed.phase },
    [callFailure(3)],
  ],
  [
    "R12+P1 Ready + Call → Running",
    ready,
    { _tag: "Call", call: call(3) },
    {
      phase: { _tag: "Running", value: 1, job: 2, call: call(3), inbox: [], ...valued, ran: 0 },
    },
    [{ _tag: "Run", job: 2, call: call(3) }],
  ],
  [
    "R12+P2 Empty + Call → Acquiring, the call queued",
    emptyCell,
    { _tag: "Call", call: call(3) },
    { phase: { _tag: "Acquiring", job: 1, waiters: noWaiters, inbox: [call(3)] } },
    [{ _tag: "Acquire", job: 1 }],
  ],
  [
    "R13 Running + Evict → Closing, a queued caller answers, the running call releasing",
    at({ ...running, phase: { ...running.phase, inbox: [call(8)] } }),
    { _tag: "Evict", reason: "Evicted" },
    {
      phase: { ...closing.phase, job: 3, releasing: releasingAt(2, [7], "Evicted", 3) },
    },
    [ended(), callInterrupted(8, "Evicted"), { _tag: "Close", job: 3 }, { _tag: "Cascade" }],
  ],
  [
    "R13 Running + Evict, the call superseded → it releases answering Superseded",
    at({ ...running, phase: { ...runningPhase, call: { ...call(7), superseded: true } } }),
    { _tag: "Evict", reason: "Evicted" },
    {
      phase: { ...closing.phase, job: 3, releasing: releasingAt(2, [7], "Superseded", 3) },
    },
    [ended(), { _tag: "Close", job: 3 }, { _tag: "Cascade" }],
  ],
  [
    "R13 Running + Evict, every caller left → the call releasing with no one to answer",
    at({ ...running, phase: { ...runningPhase, call: { ...call(7), callers: waitersOf() } } }),
    { _tag: "Evict", reason: "Evicted" },
    { phase: { ...closing.phase, job: 3, releasing: releasingAt(2, [], "Evicted", 3) } },
    [ended(), { _tag: "Close", job: 3 }, { _tag: "Cascade" }],
  ],
  [
    "R53 Closing + the Settled of a releasing call every caller left → it is released",
    at({
      ...releasingClosing,
      phase: { ...releasingClosing.phase, releasing: releasingAt(2, [], "Evicted", 2) },
    }),
    { _tag: "Settled", at: 0, job: 2, exit: success(4) },
    { phase: closing.phase },
    [{ _tag: "Released", job: 2 }],
  ],
  [
    "R53 Closing + the releasing call's Settled → its callers answer, whatever its exit",
    releasingClosing,
    { _tag: "Settled", at: 0, job: 2, exit: success(4) },
    { phase: closing.phase },
    [{ _tag: "Released", job: 2 }, callInterrupted(7, "Evicted")],
  ],
  [
    "R53 Disposed + the releasing call's Settled → its callers answer",
    at({ ...disposed, phase: { _tag: "Disposed", releasing: releasingAt(2, [7], "Stopped", 3) } }),
    { _tag: "Settled", at: 0, job: 2, exit: { _tag: "Interrupted", exit: "x" } },
    { phase: { _tag: "Disposed" } },
    [{ _tag: "Released", job: 2 }, callInterrupted(7, "Stopped")],
  ],
  [
    "R47 a releasing call's caller leaves → it leaves the call, nothing ordered: its body is already being interrupted",
    at({
      ...releasingClosing,
      phase: { ...releasingClosing.phase, releasing: releasingAt(2, [7, 8], "Evicted", 2) },
    }),
    { _tag: "Abort", caller: 7 },
    { phase: { ...releasingClosing.phase, releasing: releasingAt(2, [8], "Evicted", 2) } },
    [],
  ],
  [
    "R55 Closing + its close ended at its limit before the call → the callers answer now",
    at({
      ...releasingClosing,
      phase: { ...releasingClosing.phase, waiters: waitersOf(1) },
    }),
    { _tag: "Closed", job: 2 },
    { phase: { _tag: "Acquiring", job: 3, inbox: [], waiters: waitersOf(1) }, incarnation: 3 },
    [{ _tag: "Released", job: 2 }, callInterrupted(7, "Evicted"), { _tag: "Acquire", job: 3 }],
  ],
  [
    "R56 Disposed + the close a releasing call waits under ended → the callers answer now",
    at({ ...disposed, phase: { _tag: "Disposed", releasing: releasingAt(2, [7], "Stopped", 3) } }),
    { _tag: "Closed", job: 3 },
    { phase: { _tag: "Disposed" } },
    [{ _tag: "Released", job: 2 }, callInterrupted(7, "Stopped")],
  ],
  [
    "R20 Closing with a call releasing + Dispose → Disposed, the call still releasing",
    releasingClosing,
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed", releasing: releasingAt(2, [7], "Evicted", 2) } },
    [],
  ],
  [
    "R13 Acquiring + Evict answers the waiters at once",
    at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1) } }),
    { _tag: "Evict", reason: "Evicted" },
    { phase: { _tag: "Closing", job: 2, inbox: [], waiters: noWaiters } },
    [ended(), interrupted(1, "Evicted"), { _tag: "Close", job: 2 }, { _tag: "Cascade" }],
  ],
  [
    "R14 Failed + Evict → Empty",
    failed,
    { _tag: "Evict", reason: "Evicted" },
    { phase: { _tag: "Empty" } },
    [ended(), { _tag: "Cascade" }],
  ],
  [
    "R14c Failed{closing} + Evict → Closing, the close in flight kept",
    closingFailed,
    { _tag: "Evict", reason: "Evicted" },
    { phase: { _tag: "Closing", job: 2, waiters: noWaiters, inbox: [] } },
    [ended(), { _tag: "Cascade" }],
  ],
  [
    "R15 Empty + Evict cascades",
    emptyCell,
    { _tag: "Evict", reason: "Evicted" },
    emptyCell,
    [{ _tag: "Cascade" }],
  ],
  ["R16 Closing + Evict: nothing", closing, { _tag: "Evict", reason: "Evicted" }, closing, []],
  [
    "R17 Failed + Retry → Acquiring, the Failed incarnation's dependents cascade first",
    failed,
    { _tag: "Retry", waiter: 9 },
    { phase: { _tag: "Acquiring", job: 2, waiters: noWaiters, inbox: [] }, incarnation: 2 },
    [ended(), { _tag: "Cascade" }, { _tag: "Acquire", job: 2 }],
  ],
  [
    "R18c Failed{closing} + Retry → Closing with the retry's demand, the close in flight kept",
    closingFailed,
    { _tag: "Retry", waiter: 9 },
    { phase: { _tag: "Closing", job: 2, waiters: waitersOf(9), inbox: [] } },
    [ended(), { _tag: "Cascade" }],
  ],
  ["R18 Ready + Retry: nothing", ready, { _tag: "Retry", waiter: 9 }, ready, []],
  ["R19 Disposed + Dispose: nothing", disposed, { _tag: "Dispose" }, disposed, []],
  [
    "R20 Closing + Dispose → Disposed, the close in flight kept",
    at({ ...closing, phase: { ...closing.phase, waiters: waitersOf(1) } }),
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed" } },
    [interrupted(1, "Stopped")],
  ],
  [
    "R20f Failed{closing} + Dispose → Disposed, the failed attempt's close in flight kept",
    closingFailed,
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed" } },
    [ended("Stopped")],
  ],
  [
    "R21 Running + Dispose → Disposed, the job closed, the call releasing",
    running,
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed", releasing: releasingAt(2, [7], "Stopped", 3) } },
    [ended("Stopped"), { _tag: "Close", job: 3 }],
  ],
  [
    "R21 Empty + Dispose → Disposed",
    emptyCell,
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed" } },
    [],
  ],
  [
    "R30 Acquiring + stale Settled is refused",
    acquiring,
    { _tag: "Settled", at: 0, job: 9, exit: success(1) },
    acquiring,
    [],
  ],
  [
    "R31 Acquiring + Success → Ready",
    at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1, 2) } }),
    { _tag: "Settled", at: 0, job: 1, exit: success(5) },
    { phase: { _tag: "Ready", value: 5, ...valued } },
    [read(1), read(2), committed],
  ],
  [
    "R31+P1 Acquiring + Success with a queued call → Ready, then P1 runs the call",
    at({ ...acquiring, phase: { ...acquiring.phase, inbox: [call(3)] } }),
    { _tag: "Settled", at: 0, job: 1, exit: success(5) },
    {
      phase: { _tag: "Running", value: 5, job: 2, call: call(3), inbox: [], ...valued, ran: 0 },
    },
    [committed, { _tag: "Run", job: 2, call: call(3) }],
  ],
  [
    "R32 Acquiring + Failure → Failed{closing}, the waiters and calls read it, the close ordered",
    at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1), inbox: [call(3)] } }),
    { _tag: "Settled", at: 0, job: 1, exit: { _tag: "Failure", failure: "boom", exit: "boom" } },
    { phase: { _tag: "Failed", failure: "boom", closing: 2 } },
    [failure(1), callFailure(3), { _tag: "Close", job: 2 }],
  ],
  [
    "R33 Acquiring + Interrupted → Closing, its scope closed as the cell's close",
    at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1), inbox: [call(3)] } }),
    { _tag: "Settled", at: 0, job: 1, exit: { _tag: "Interrupted", exit: "x" } },
    {
      phase: { _tag: "Closing", job: 2, waiters: noWaiters, inbox: [] },
    },
    [
      interrupted(1, "AcquireInterrupted"),
      callInterrupted(3, "AcquireInterrupted"),
      ended("AcquireInterrupted"),
      { _tag: "Close", job: 2 },
    ],
  ],
  [
    "R34 Running + stale Settled is refused",
    running,
    { _tag: "Settled", at: 0, job: 1, exit: success(2) },
    running,
    [],
  ],
  [
    "R36 Running + Failure → Ready unchanged",
    running,
    { _tag: "Settled", at: 0, job: 2, exit: { _tag: "Failure", failure: "f", exit: "f" } },
    { phase: { _tag: "Ready", value: 1, ...valued } },
    [callExit(7, "f")],
  ],
  [
    "R36 Running + Success → Ready with the value it had: a call never replaces the result",
    running,
    { _tag: "Settled", at: 0, job: 2, exit: success(4) },
    { phase: { _tag: "Ready", value: 1, ...valued } },
    [callExit(7, 4)],
  ],
  [
    "R38 Closing + a Closed not of its close is refused",
    closing,
    { _tag: "Closed", job: 1 },
    closing,
    [],
  ],
  [
    "R40 Closing + the ended incarnation's late Settled is refused",
    closing,
    { _tag: "Settled", at: 0, job: 1, exit: { _tag: "Interrupted", exit: "x" } },
    closing,
    [],
  ],
  [
    "R40 Failed{closing} + the failed attempt's own late Settled is refused",
    closingFailed,
    { _tag: "Settled", at: 0, job: 2, exit: success(1) },
    closingFailed,
    [],
  ],
  [
    "R38 Disposed + the Closed of the close its dispose ordered is refused",
    disposed,
    { _tag: "Closed", job: 2 },
    disposed,
    [],
  ],
  [
    "R39+P2 Closing ended with demand → acquire again",
    at({ ...closing, phase: { ...closing.phase, waiters: waitersOf(1) } }),
    { _tag: "Closed", job: 2 },
    { phase: { _tag: "Acquiring", job: 3, inbox: [], waiters: waitersOf(1) }, incarnation: 3 },
    [{ _tag: "Acquire", job: 3 }],
  ],
  [
    "R39f Failed{closing} ended → Failed",
    closingFailed,
    { _tag: "Closed", job: 2 },
    { phase: { _tag: "Failed", failure: "boom" } },
    [],
  ],
  [
    "R40 Failed{closing} + a Settled not of its close is refused",
    closingFailed,
    { _tag: "Settled", at: 0, job: 1, exit: success(1) },
    closingFailed,
    [],
  ],
  [
    "R40 Disposed + Settled: nothing",
    disposed,
    { _tag: "Settled", at: 0, job: 1, exit: success(1) },
    disposed,
    [],
  ],
  [
    "R12 Running + latest of its name → the running call superseded and interrupted",
    running,
    { _tag: "Call", call: { ...call(8), admission: "latest" } },
    {
      phase: {
        ...runningPhase,
        call: { ...call(7), superseded: true },
        inbox: [{ ...call(8), admission: "latest" }],
      },
    },
    [{ _tag: "Interrupt", job: 2 }],
  ],
  [
    "R21 Acquiring + Dispose → Disposed, the attempt closed",
    at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1) } }),
    { _tag: "Dispose" },
    { phase: { _tag: "Disposed" } },
    [interrupted(1, "Stopped"), ended("Stopped"), { _tag: "Close", job: 2 }],
  ],
  [
    "R35 Running superseded + Success → Ready unchanged, Superseded",
    at({ ...running, phase: { ...runningPhase, call: { ...call(7), superseded: true } } }),
    { _tag: "Settled", at: 0, job: 2, exit: success(4) },
    { phase: { _tag: "Ready", value: 1, ...valued } },
    [callInterrupted(7, "Superseded")],
  ],
  [
    "R46 Running + its only caller leaves → the job interrupted, no one answered",
    running,
    { _tag: "Abort", caller: 7 },
    { phase: { ...runningPhase, call: { ...call(7), callers: waitersOf() } } },
    [{ _tag: "Interrupt", job: 2 }],
  ],
  [
    "R46 Running + a joiner leaves while its placer stays → the job runs on",
    at({ ...running, phase: { ...runningPhase, call: { ...call(7), callers: waitersOf(7, 8) } } }),
    { _tag: "Abort", caller: 8 },
    { phase: { ...runningPhase, call: call(7) } },
    [],
  ],
  [
    "R47 a caller already answered aborts → nothing",
    at({ ...acquiring, phase: { ...acquiring.phase, inbox: [call(7)] } }),
    { _tag: "Abort", caller: 9 },
    { phase: { ...acquiring.phase, inbox: [call(7)] } },
    [],
  ],
  [
    "R48 a joiner leaves a queued call → the call stays",
    at({
      ...acquiring,
      phase: { ...acquiring.phase, inbox: [{ ...call(7), callers: waitersOf(7, 8) }] },
    }),
    { _tag: "Abort", caller: 8 },
    { phase: { ...acquiring.phase, inbox: [call(7)] } },
    [],
  ],
  [
    "R48 the placer leaves a queued call while a joiner stays → the call stays",
    at({
      ...acquiring,
      phase: { ...acquiring.phase, inbox: [{ ...call(7), callers: waitersOf(7, 8) }] },
    }),
    { _tag: "Abort", caller: 7 },
    { phase: { ...acquiring.phase, inbox: [{ ...call(7), callers: waitersOf(8) }] } },
    [],
  ],
  [
    "R49 the last caller leaves a queued call → it goes, and the acquire goes on",
    at({
      ...acquiring,
      phase: { ...acquiring.phase, inbox: [{ ...call(7), callers: waitersOf(8) }] },
    }),
    { _tag: "Abort", caller: 8 },
    { phase: { ...acquiring.phase, inbox: [] } },
    [],
  ],
  [
    "R13 Ready + Evict → Closing",
    ready,
    { _tag: "Evict", reason: "Evicted" },
    { phase: { _tag: "Closing", job: 2, waiters: noWaiters, inbox: [] } },
    [ended(), { _tag: "Close", job: 2 }, { _tag: "Cascade" }],
  ],
  // With no demand left, the close ends at Empty and acquires nothing.
  [
    "R39 Closing ended with no demand → Empty",
    closing,
    { _tag: "Closed", job: 2 },
    { phase: { _tag: "Empty" } },
    [],
  ],
  [
    "R36+P1 Running + Failure with a queued call → Ready, then P1 runs the queued call",
    at({ ...running, phase: { ...running.phase, inbox: [call(8)] } }),
    { _tag: "Settled", at: 0, job: 2, exit: { _tag: "Failure", failure: "f", exit: "f" } },
    {
      phase: { _tag: "Running", value: 1, job: 3, call: call(8), inbox: [], ...valued, ran: 0 },
    },
    [callExit(7, "f"), { _tag: "Run", job: 3, call: call(8) }],
  ],
  [
    "R51 Ready + a Call pinned to its incarnation → Running, as R12",
    ready,
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: { _tag: "Running", value: 1, job: 2, call: call(3), inbox: [], ...valued, ran: 0 } },
    [{ _tag: "Run", job: 2, call: call(3) }],
  ],
  [
    "R51 Running + a Call pinned to its incarnation queues, as R12",
    running,
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: { ...runningPhase, inbox: [call(3)] } },
    [],
  ],
  [
    "R51 Ready + a Call pinned to an ended incarnation → Evicted, never queued",
    at({ ...ready, incarnation: 2 }),
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: ready.phase, incarnation: 2 },
    [callInterrupted(3, "Evicted")],
  ],
  [
    "R51 Closing + a pinned Call → Evicted, never queued behind the close",
    closing,
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: closing.phase },
    [callInterrupted(3, "Evicted")],
  ],
  [
    "R51 Acquiring + a Call pinned to the incarnation before → Evicted",
    at({ ...acquiring, incarnation: 2 }),
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: acquiring.phase },
    [callInterrupted(3, "Evicted")],
  ],
  [
    "R51 Disposed + a pinned Call → Stopped, as R10",
    disposed,
    { _tag: "Call", call: call(3), incarnation: 1 },
    { phase: disposed.phase },
    [callInterrupted(3, "Stopped")],
  ],
  [
    "R52 Ready + an Evict stamped with its incarnation → Closing, as R13",
    ready,
    { _tag: "Evict", reason: "Evicted", incarnation: 1 },
    { phase: { _tag: "Closing", job: 2, waiters: noWaiters, inbox: [] } },
    [ended(), { _tag: "Close", job: 2 }, { _tag: "Cascade" }],
  ],
  [
    "R52 Failed + an Evict stamped with its incarnation → Empty, as R14",
    failed,
    { _tag: "Evict", reason: "Evicted", incarnation: 1 },
    { phase: { _tag: "Empty" } },
    [ended(), { _tag: "Cascade" }],
  ],
  [
    "R52 Ready + an Evict stamped with an ended incarnation: refused by the stamp",
    at({ ...ready, incarnation: 2 }),
    { _tag: "Evict", reason: "Evicted", incarnation: 1 },
    { phase: ready.phase, incarnation: 2 },
    [],
  ],
  [
    "R52 Acquiring + an Evict stamped with the incarnation before: refused by the stamp",
    at({ ...acquiring, incarnation: 2 }),
    { _tag: "Evict", reason: "Evicted", incarnation: 1 },
    { phase: acquiring.phase, incarnation: 2 },
    [],
  ],
  [
    "R57 Running + a call whose caller left that only joins the running one → it joins, nothing ordered",
    running,
    { _tag: "Call", call: { ...call(8), text: "7", admission: "join" }, left: true },
    { phase: { ...runningPhase, call: { ...call(7), callers: waitersOf(7, 8) } } },
    [],
  ],
  [
    "R57 Running + a latest call whose caller left that only joins the running one → it joins",
    running,
    { _tag: "Call", call: { ...call(8), text: "7", admission: "latest" }, left: true },
    { phase: { ...runningPhase, call: { ...call(7), callers: waitersOf(7, 8) } } },
    [],
  ],
  [
    "R57 Running + a call whose caller left that would queue → nothing",
    running,
    { _tag: "Call", call: call(8), left: true },
    { phase: runningPhase },
    [],
  ],
  [
    "R57 Running + a latest call whose caller left that would supersede → nothing",
    running,
    { _tag: "Call", call: { ...call(8), admission: "latest" }, left: true },
    { phase: runningPhase },
    [],
  ],
  [
    "R57 Running every caller left + a join whose caller left → nothing, it never queues",
    at({ ...running, phase: { ...runningPhase, call: { ...call(7), callers: waitersOf() } } }),
    { _tag: "Call", call: { ...call(8), text: "7", admission: "join" }, left: true },
    { phase: { ...runningPhase, call: { ...call(7), callers: waitersOf() } } },
    [],
  ],
  [
    "R57 Ready + a call whose caller left → nothing runs",
    ready,
    { _tag: "Call", call: call(3), left: true },
    { phase: ready.phase },
    [],
  ],
  [
    "R57 Empty + a call whose caller left → nothing acquires",
    emptyCell,
    { _tag: "Call", call: call(3), left: true },
    { phase: emptyCell.phase },
    [],
  ],
  [
    "R57 Disposed + a call whose caller left → no answer",
    disposed,
    { _tag: "Call", call: call(3), left: true },
    { phase: disposed.phase },
    [],
  ],
  [
    "R57 Failed + a call whose caller left → no answer",
    failed,
    { _tag: "Call", call: call(3), left: true },
    { phase: failed.phase },
    [],
  ],
  [
    "R57 Ready + a pinned call of an ended incarnation whose caller left → no answer",
    at({ ...ready, incarnation: 2 }),
    { _tag: "Call", call: call(3), incarnation: 1, left: true },
    { phase: ready.phase, incarnation: 2 },
    [],
  ],
  [
    "R57 Running on incarnation 2 + a left call pinned to incarnation 1 that would join → nothing",
    at({ ...running, incarnation: 2 }),
    {
      _tag: "Call",
      call: { ...call(8), text: "7", admission: "join" },
      incarnation: 1,
      left: true,
    },
    { phase: runningPhase, incarnation: 2 },
    [],
  ],
  [
    "R49 Running + the only caller of a queued call leaves → it leaves the inbox, the running call stays",
    at({ ...running, phase: { ...running.phase, inbox: [call(8)] } }),
    { _tag: "Abort", caller: 8 },
    { phase: { ...runningPhase, inbox: [] } },
    [],
  ],
  [
    "R31 Acquiring + Success → Ready current from the settle's time, unmarked",
    acquiring,
    { _tag: "Settled", at: 4, job: 1, exit: success(5) },
    { phase: { _tag: "Ready", value: 5, validity: current(4), marks: 0 } },
    [committed],
  ],
  [
    "R58 Ready + Invalidate → stale from its time, the mark counted",
    ready,
    { _tag: "Invalidate", at: 5 },
    readyAs(staleFrom5, 1),
    [],
  ],
  [
    "R58 Running + Invalidate pinned to its incarnation → stale, the call kept",
    running,
    { _tag: "Invalidate", at: 5, incarnation: 1 },
    { phase: { ...runningPhase, validity: staleFrom5, marks: 1 } },
    [],
  ],
  [
    "R58 Ready stale + Invalidate → stale from the first mark, the mark counted",
    readyWith(staleFrom5),
    { _tag: "Invalidate", at: 8 },
    readyAs(staleFrom5, 1),
    [],
  ],
  [
    "R58 Ready held + Invalidate → the hold lifts",
    readyWith(heldFrom6),
    { _tag: "Invalidate", at: 8 },
    readyAs(staleFrom5, 1),
    [],
  ],
  [
    "R58 Ready + Invalidate pinned to an ended incarnation → nothing",
    readyWith(current(0), 0, 2),
    { _tag: "Invalidate", at: 5, incarnation: 1 },
    { ...readyAs(current(0)), incarnation: 2 },
    [],
  ],
  [
    "R58 Acquiring + Invalidate → nothing: no value to mark",
    acquiring,
    { _tag: "Invalidate", at: 5 },
    { phase: acquiring.phase },
    [],
  ],
  [
    "R59 Ready + Elapse → stale from the time it aged, no mark",
    ready,
    { _tag: "Elapse", stale: 20, lift: false },
    readyAs({ _tag: "Stale", at: 20 }),
    [],
  ],
  [
    "R59 Ready stale + Elapse → stale from the first time",
    readyWith(staleFrom5),
    { _tag: "Elapse", stale: 20, lift: false },
    readyAs(staleFrom5),
    [],
  ],
  [
    "R59 Ready held + Elapse lifting → stale again",
    readyWith(heldFrom6),
    { _tag: "Elapse", stale: undefined, lift: true },
    readyAs(staleFrom5),
    [],
  ],
  [
    "R60 Running refresh + Success → Ready current from the settle's time",
    runningWith("refresh", staleFrom5, 1),
    settledAt9(success(4)),
    readyAs(current(9), 1),
    [callExit(7, 4)],
  ],
  [
    "R60 Running refresh marked after it was ordered + Success → still stale",
    runningWith("refresh", staleFrom5, 1, 0),
    settledAt9(success(4)),
    readyAs(staleFrom5, 1),
    [callExit(7, 4)],
  ],
  [
    "R60 Running refresh held and marked after it was ordered + Success → stale, the hold lifted",
    runningWith("refresh", heldFrom6, 1, 0),
    settledAt9(success(4)),
    readyAs(staleFrom5, 1),
    [callExit(7, 4)],
  ],
  [
    "R60 Running operation + Success with invalidate → stale from the settle's time, marked",
    runningWith("operation", current(0)),
    settledAt9(success(4), invalidateWord),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [callExit(7, 4)],
  ],
  [
    "R60 Running operation + Success with confirm and no later mark → current from the settle",
    runningWith("operation", staleFrom5, 1),
    settledAt9(success(4), { _tag: "Confirm", marks: 1 }),
    readyAs(current(9), 1),
    [callExit(7, 4)],
  ],
  [
    "R60 Running operation + Success with confirm and a mark after it → still stale",
    runningWith("operation", staleFrom5, 2),
    settledAt9(success(4), { _tag: "Confirm", marks: 1 }),
    readyAs(staleFrom5, 2),
    [callExit(7, 4)],
  ],
  [
    "R60 Running operation + Failure with invalidate → unchanged: a failed body's word drops",
    runningWith("operation", current(0)),
    settledAt9(failedWith, invalidateWord),
    readyAs(current(0)),
    [callExit(7, "f")],
  ],
  [
    "R60 Running operation every caller left + Success with invalidate → unchanged",
    runningWith("operation", current(0), 0, 0, { callers: waitersOf() }),
    settledAt9(success(4), invalidateWord),
    readyAs(current(0)),
    [],
  ],
  [
    "R60 Running operation superseded + Success with invalidate → unchanged",
    runningWith("operation", current(0), 0, 0, { superseded: true }),
    settledAt9(success(4), invalidateWord),
    readyAs(current(0)),
    [callInterrupted(7, "Superseded")],
  ],
  [
    "R60+P1 Running marked twice + Success with a queued call → the call runs at two marks",
    at({
      ...runningWith("operation", staleFrom5, 2),
      phase: { ...runningWith("operation", staleFrom5, 2).phase, inbox: [call(8)] },
    }),
    settledAt9(success(4)),
    {
      phase: {
        _tag: "Running",
        value: 1,
        job: 3,
        call: call(8),
        inbox: [],
        validity: staleFrom5,
        marks: 2,
        ran: 2,
      },
    },
    [callExit(7, 4), { _tag: "Run", job: 3, call: call(8) }],
  ],
  [
    "R61 Running refresh of a stale value + Failure → held from the settle's time",
    runningWith("refresh", staleFrom5, 1),
    settledAt9(failedWith),
    readyAs({ _tag: "Held", at: 5, heldAt: 9 }, 1),
    [callExit(7, "f")],
  ],
  [
    "R61 Running refresh of a stale value that interrupts itself → held",
    runningWith("refresh", staleFrom5, 1),
    settledAt9({ _tag: "Interrupted", exit: "x" }),
    readyAs({ _tag: "Held", at: 5, heldAt: 9 }, 1),
    [callExit(7, "x")],
  ],
  [
    "R61 Running refresh of a current value + Failure → current as it was",
    runningWith("refresh", current(0)),
    settledAt9(failedWith),
    readyAs(current(0)),
    [callExit(7, "f")],
  ],
  [
    "R62 Running always marking + Success → stale from the settle's time, marked",
    runningWith("operation", current(0), 0, 0, { invalidates: true }),
    settledAt9(success(4)),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [callExit(7, 4)],
  ],
  [
    "R62 Running always marking + Failure → marked: the body may have reached the server",
    runningWith("operation", current(0), 0, 0, { invalidates: true }),
    settledAt9(failedWith),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [callExit(7, "f")],
  ],
  [
    "R62 Running always marking + Interrupted → marked",
    runningWith("operation", current(0), 0, 0, { invalidates: true }),
    settledAt9({ _tag: "Interrupted", exit: "x" }),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [callExit(7, "x")],
  ],
  [
    "R62 Running always marking, every caller left + Success → marked, no one answered",
    runningWith("operation", current(0), 0, 0, { invalidates: true, callers: waitersOf() }),
    settledAt9(success(4)),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [],
  ],
  [
    "R62 Running always marking, superseded + Success → marked, it answers Superseded",
    runningWith("operation", current(0), 0, 0, { invalidates: true, superseded: true }),
    settledAt9(success(4)),
    readyAs({ _tag: "Stale", at: 9 }, 1),
    [callInterrupted(7, "Superseded")],
  ],
  [
    "R62 Running always marking + Success with a matching confirm → marked: the mark wins",
    runningWith("operation", staleFrom5, 1, 1, { invalidates: true }),
    settledAt9(success(4), { _tag: "Confirm", marks: 1 }),
    readyAs(staleFrom5, 2),
    [callExit(7, 4)],
  ],
  [
    "R62 Running always marking, held + Failure → the hold lifts, marked",
    runningWith("operation", heldFrom6, 1, 1, { invalidates: true }),
    settledAt9(failedWith),
    readyAs(staleFrom5, 2),
    [callExit(7, "f")],
  ],
];
describe("the cell step", () => {
  test.each(rows.map((row) => [row[0], row] as const))("%s", (_, [
    ,
    cell,
    intent,
    expected,
    orders,
  ]) => {
    const [next, emitted] = step(cell, intent, counting(cell));
    expect(next).toMatchObject(expected as Record<string, unknown>);
    expect(emitted).toEqual(orders as Array<Order>);
    expect(next).not.toHaveProperty("waiters");
    expect(next).not.toHaveProperty("inbox");
    const { phase } = next;
    const waiting = phase._tag === "Acquiring" || phase._tag === "Closing";
    if (!waiting) {
      expect(next.phase).not.toHaveProperty("waiters");
    }
    if (!waiting && phase._tag !== "Running") {
      expect(next.phase).not.toHaveProperty("inbox");
    }
  });

  test("demand is one count: waiters and queued calls", () => {
    expect(
      demandOf(
        at({
          ...acquiring,
          phase: { ...acquiring.phase, waiters: waitersOf(1), inbox: [call(4)] },
        })
      )
    ).toBe(2);
  });

  // A list a demand copies would make n demands during one acquire cost O(n^2): seconds at 100k.
  test("a demand during an acquire costs the same however many already wait, and every waiter reads", () => {
    const count = 100_000;
    const mint = counting(acquiring);
    let cell: Cell = acquiring;
    for (let waiter = 1; waiter <= count; waiter += 1) {
      cell = step(cell, { _tag: "Demand", waiter }, mint)[0];
    }
    expect(demandOf(cell)).toBe(count);
    expect(demandOf(acquiring)).toBe(0);
    const [, orders] = step(cell, { _tag: "Settled", at: 0, job: 1, exit: success(1) }, mint);
    const answered = orders.flatMap((order) => (order._tag === "AnswerWaiter" ? [order.to] : []));
    expect(answered).toEqual(Array.from({ length: count }, (_, index) => index + 1));
  });

  test("a failed acquire answers before its close ends, and is Failed once the close ends", () => {
    const mint = counting(acquiring);
    const [closingCell, first] = step(
      at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1) } }),
      {
        _tag: "Settled",
        at: 0,
        job: 1,
        exit: { _tag: "Failure", failure: "boom", exit: "boom" },
      },
      mint
    );
    expect(first).toEqual([failure(1), { _tag: "Close", job: 2 }]);
    const [after, second] = step(closingCell, { _tag: "Closed", job: 2 }, mint);
    expect(after.phase).toEqual({ _tag: "Failed", failure: "boom" });
    expect(second).toEqual([]);
  });

  test("a socket closes before the next acquire: Ready + Evict + Demand acquires only after the close", () => {
    const mint = counting(ready);
    const [closingCell, first] = step(ready, { _tag: "Evict", reason: "Evicted" }, mint);
    const [waiting, second] = step(closingCell, { _tag: "Demand", waiter: 1 }, mint);
    expect(first.filter((order) => order._tag === "Acquire")).toEqual([]);
    expect(second).toEqual([]);
    const [, third] = step(waiting, { _tag: "Closed", job: 2 }, mint);
    expect(third).toEqual([{ _tag: "Acquire", job: 3 }]);
  });

  test("a placer that leaves its running call is not answered, neither as it leaves nor when the call settles", () => {
    const joined = at({
      ...running,
      phase: { ...runningPhase, call: { ...call(7), callers: waitersOf(7, 8) } },
    });
    const mint = counting(joined);
    const [left, first] = step(joined, { _tag: "Abort", caller: 7 }, mint);
    expect(first).toEqual([]);
    const [, settled] = step(
      left,
      {
        _tag: "Settled",
        at: 0,
        job: 2,
        exit: { _tag: "Failure", failure: "f", exit: "f" },
      },
      mint
    );
    const callers = (orders: ReadonlyArray<Order>): ReadonlyArray<Order> =>
      orders.filter((order) => order._tag === "AnswerCallers");
    expect(callers(settled)).toEqual([callExit(8, "f")]);
    const [releasing, evicted] = step(left, { _tag: "Evict", reason: "Evicted" }, mint);
    expect(callers(evicted)).toEqual([]);
    const [, released] = step(
      releasing,
      {
        _tag: "Settled",
        at: 0,
        job: 2,
        exit: { _tag: "Interrupted", exit: "x" },
      },
      mint
    );
    expect(callers(released)).toEqual([callInterrupted(8, "Evicted")]);
  });

  const deserted = at({
    ...running,
    phase: { ...runningPhase, call: { ...call(7), callers: waitersOf() } },
  });

  test("a join meets a running call every caller left: it queues, sharing no interruption", () => {
    const joiner: Call = { ...call(9), admission: "join" };
    const mint = counting(deserted);
    const [after, orders] = step(deserted, { _tag: "Call", call: joiner }, mint);
    expect(orders).toEqual([]);
    expect(after.phase._tag === "Running" ? after.phase.inbox : undefined).toEqual([joiner]);
    expect(after.phase).toEqual({ ...deserted.phase, inbox: [joiner] });
  });

  test("a join meets a superseded running call: it joins the latest call waiting behind it", () => {
    const latest: Call = { ...call(8), text: "x", admission: "latest" };
    const superseded = at({
      ...running,
      phase: {
        ...runningPhase,
        call: { ...call(7), text: "x", superseded: true },
        inbox: [latest],
      },
    });
    const mint = counting(superseded);
    const [after, orders] = step(
      superseded,
      {
        _tag: "Call",
        call: { ...call(9), text: "x", admission: "join" },
      },
      mint
    );
    expect(orders).toEqual([]);
    expect(after.phase._tag === "Running" ? after.phase.inbox : undefined).toEqual([
      { ...latest, callers: waitersOf(8, 9) },
    ]);
  });

  test("latest meets a running call every caller left: superseded, with no second interrupt", () => {
    const latest: Call = { ...call(9), admission: "latest" };
    const mint = counting(deserted);
    const [after, orders] = step(deserted, { _tag: "Call", call: latest }, mint);
    expect(orders).toEqual([]);
    expect(after.phase._tag === "Running" ? after.phase.inbox : undefined).toEqual([latest]);
    expect(after.phase).toEqual({
      ...runningPhase,
      call: { ...call(7), callers: waitersOf(), superseded: true },
      inbox: [latest],
    });
    const [, settled] = step(
      after,
      {
        _tag: "Settled",
        at: 0,
        job: 2,
        exit: { _tag: "Success", value: 5, exit: "ok" },
      },
      mint
    );
    expect(settled.filter((order) => order._tag === "Committed")).toEqual([]);
  });

  test("latest made with the input of a running call every caller left supersedes it, never joins", () => {
    const abandoned = at({
      ...running,
      phase: { ...runningPhase, call: { ...call(7), text: "x", callers: waitersOf() } },
    });
    const latest: Call = { ...call(9), text: "x", admission: "latest" };
    const mint = counting(abandoned);
    const [after, orders] = step(abandoned, { _tag: "Call", call: latest }, mint);
    expect(orders).toEqual([]);
    expect(after.phase).toEqual({
      ...runningPhase,
      call: { ...call(7), text: "x", callers: waitersOf(), superseded: true },
      inbox: [latest],
    });
  });

  test("an acquire that interrupts itself acquires again only after its own close", () => {
    const mint = counting(acquiring);
    const [closingCell, first] = step(
      at({ ...acquiring, phase: { ...acquiring.phase, waiters: waitersOf(1) } }),
      {
        _tag: "Settled",
        at: 0,
        job: 1,
        exit: { _tag: "Interrupted", exit: "x" },
      },
      mint
    );
    const [waiting, second] = step(closingCell, { _tag: "Demand", waiter: 2 }, mint);
    expect(first.filter((order) => order._tag === "Acquire")).toEqual([]);
    expect(second).toEqual([]);
    const [, third] = step(waiting, { _tag: "Closed", job: 2 }, mint);
    expect(third).toEqual([{ _tag: "Acquire", job: 3 }]);
  });
});
