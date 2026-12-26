// The four insert rules. The first case is the superseded-at-insert witness: trade's position
// estimate (`positionAdjustment.ts:144`) fetches an estimate per call; once a newer estimate is
// inserted, the older one is answered Superseded, even when it settles first, and the newer one runs.
// A call's settle never replaces the result.
import { describe, expect, test } from "bun:test";
import { admit } from "../../src/kernel/admission";
import { type Call, type Cell, emptyCell, type Intent, step } from "../../src/kernel/cell";
import { landedAt } from "../../src/kernel/validity";
import { waitersOf } from "../../src/kernel/waiters";

const valued = landedAt(0);

// A call's input text defaults to its id's, so two calls share an input only when a case says so.
const call = (id: number, name: string, admission: Call["admission"], text = `${id}`): Call => ({
  id,
  name,
  text,
  input: undefined,
  admission,
  callers: waitersOf(id),
  superseded: false,
  invalidates: false,
  kind: "operation",
});

const run = (cell: Cell, ...intents: ReadonlyArray<Intent>) => {
  let current = cell;
  const orders = [];
  // Each incarnation's acquire took a job id, and the job on the phase its own, so the next id is
  // past them all.
  let jobs = Math.max(cell.incarnation, "job" in cell.phase ? cell.phase.job : 0);
  const mint = (): number => {
    jobs += 1;
    return jobs;
  };
  for (const intent of intents) {
    const [next, emitted] = step(current, intent, mint);
    current = next;
    orders.push(...emitted);
  }
  return { cell: current, orders };
};

const ready = (value: unknown): Cell => ({
  ...emptyCell,
  phase: { _tag: "Ready", value, ...valued },
  incarnation: 1,
});

describe("the superseded-at-insert witness", () => {
  test("a stale estimate that settles after a newer one was inserted never commits", () => {
    const stale = call(10, "estimate", "latest");
    const fresh = call(11, "estimate", "latest");
    const started = run(ready({ estimate: "none" }), { _tag: "Call", call: stale });
    expect(started.cell.phase).toMatchObject({ _tag: "Running", job: 2, call: { id: 10 } });
    const inserted = run(started.cell, { _tag: "Call", call: fresh });
    expect(inserted.orders).toEqual([{ _tag: "Interrupt", job: 2 }]);
    // The stale call already staged its replace and settles with Success before the interrupt lands.
    const settled = run(inserted.cell, {
      _tag: "Settled",
      at: 0,
      job: 2,
      exit: { _tag: "Success", value: undefined, exit: "stale" },
    });
    expect(settled.orders).toEqual([
      { _tag: "AnswerCallers", to: [10], answer: { _tag: "Interrupted", reason: "Superseded" } },
      { _tag: "Run", job: 3, call: fresh },
    ]);
    const done = run(settled.cell, {
      _tag: "Settled",
      at: 0,
      job: 3,
      exit: { _tag: "Success", value: undefined, exit: "fresh" },
    });
    expect(done.orders).toEqual([
      { _tag: "AnswerCallers", to: [11], answer: { _tag: "Exit", exit: "fresh" } },
    ]);
    expect(done.cell.phase).toEqual({ _tag: "Ready", value: { estimate: "none" }, ...valued });
  });

  test("a queued estimate is answered Superseded the moment a newer one is inserted", () => {
    const blocker = call(1, "update", "queue");
    const queued = call(2, "estimate", "latest");
    const newer = call(3, "estimate", "latest");
    const admitted = admit(blocker, [queued], newer);
    expect(admitted).toEqual({
      inbox: [newer],
      running: blocker,
      answers: [[2, { _tag: "Interrupted", reason: "Superseded" }]],
      interrupt: false,
    });
  });
});

describe("the four insert rules", () => {
  test("queue appends behind whatever is there", () => {
    const first = call(1, "a", "queue");
    const second = call(2, "a", "queue");
    expect(admit(first, [], second)).toEqual({
      inbox: [second],
      running: first,
      answers: [],
      interrupt: false,
    });
    const third = call(3, "a", "queue");
    expect(admit(first, [second], third).inbox).toEqual([second, third]);
  });

  test("reject answers Rejected only while a call of its name is in flight", () => {
    const save = call(1, "save", "reject");
    const again = call(2, "save", "reject");
    expect(admit(save, [], again).answers).toEqual([[2, { _tag: "Rejected" }]]);
    expect(admit(call(9, "load", "queue"), [save], again).answers).toEqual([
      [2, { _tag: "Rejected" }],
    ]);
    // Another name running or waiting, such as a background refresh, leaves it to queue.
    const busy = call(3, "refresh", "latest");
    expect(admit(busy, [], again)).toEqual({
      inbox: [again],
      running: busy,
      answers: [],
      interrupt: false,
    });
    expect(admit(undefined, [busy], again).inbox).toEqual([busy, again]);
    // A running call every caller left is not in flight.
    expect(admit({ ...save, callers: waitersOf() }, [], again).inbox).toEqual([again]);
    expect(admit(undefined, [], again).inbox).toEqual([again]);
  });

  test("join rides the running or queued call of its name made with the same input", () => {
    const running = call(1, "load", "join", "x");
    const joiner = call(2, "load", "join", "x");
    expect(admit(running, [], joiner).running).toEqual({ ...running, callers: waitersOf(1, 2) });
    const queued = call(3, "load", "join", "x");
    expect(admit(call(9, "other", "queue"), [queued], joiner).inbox).toEqual([
      { ...queued, callers: waitersOf(3, 2) },
    ]);
    expect(admit(undefined, [], joiner).inbox).toEqual([joiner]);
  });

  test("join queues a call made with another input behind, and a later one of that input joins it", () => {
    const running = call(1, "load", "join", "x");
    const other = call(2, "load", "join", "y");
    const first = admit(running, [], other);
    expect(first).toEqual({ inbox: [other], running, answers: [], interrupt: false });
    const second = admit(first.running, first.inbox, call(3, "load", "join", "y"));
    expect(second.running).toEqual(running);
    expect(second.inbox).toEqual([{ ...other, callers: waitersOf(2, 3) }]);
  });

  test("latest joins the newest call in flight made with the same input instead of restarting it", () => {
    const running = call(1, "e", "latest", "x");
    const same = admit(running, [], call(2, "e", "latest", "x"));
    expect(same).toEqual({
      inbox: [],
      running: { ...running, callers: waitersOf(1, 2) },
      answers: [],
      interrupt: false,
    });
    const newer = call(2, "e", "latest", "y");
    const superseding = admit(running, [], newer);
    const back = admit(superseding.running, superseding.inbox, call(3, "e", "latest", "y"));
    expect(back.inbox).toEqual([{ ...newer, callers: waitersOf(2, 3) }]);
    expect(back.answers).toEqual([]);
  });

  test("latest supersedes the newest call when its input differs, even if an older one matches", () => {
    const running = call(1, "e", "latest", "x");
    const newer = call(2, "e", "latest", "y");
    const superseding = admit(running, [], newer);
    const returning = call(3, "e", "latest", "x");
    const third = admit(superseding.running, superseding.inbox, returning);
    expect(third.inbox).toEqual([returning]);
    expect(third.answers).toEqual([[2, { _tag: "Interrupted", reason: "Superseded" }]]);
    expect(third.running?.callers).toEqual(waitersOf(1));
    expect(third.interrupt).toBe(false);
  });

  test("latest interrupts the running call once, and its joiners hear Superseded too", () => {
    const running = { ...call(1, "e", "latest"), callers: waitersOf(1, 5) };
    const newer = call(2, "e", "latest");
    const first = admit(running, [], newer);
    expect(first.interrupt).toBe(true);
    expect(first.running?.superseded).toBe(true);
    const third = call(3, "e", "latest");
    const second = admit(first.running, first.inbox, third);
    expect(second.interrupt).toBe(false);
    expect(second.answers).toEqual([[2, { _tag: "Interrupted", reason: "Superseded" }]]);
    const joined = admit(first.running, [{ ...newer, callers: waitersOf(2, 6) }], third);
    expect(joined.answers).toEqual([
      [2, { _tag: "Interrupted", reason: "Superseded" }],
      [6, { _tag: "Interrupted", reason: "Superseded" }],
    ]);
  });
});
