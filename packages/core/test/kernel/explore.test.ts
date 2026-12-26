// Every sequence of intents up to a depth, stepped through the cell with a model of the interpreter
// around it: which jobs are in flight, which readers and callers still wait, and which callers
// left. Each step is checked against what the interpreter relies on, and the rows the sequences
// reach are checked against the matrix below, so a row that changes, appears or goes away fails
// here first. The model holds the interpreter's own guarantees: a close's `Closed` comes after the
// settle of every job its incarnation ran, unless the close gives up at its limit first, and a
// caller that leaves posts its `Abort`, which may run after jobs already posted.
import { describe, expect, test } from "bun:test";
import type { Admission } from "../../src/kernel/admission";
import {
  type Call,
  type Cell,
  emptyCell,
  type Intent,
  type Order,
  step,
} from "../../src/kernel/cell";
import { waitersOf } from "../../src/kernel/waiters";

type JobKind = "acquire" | "run" | "close";

interface World {
  cell: Cell;
  minted: number;
  nextId: number;
  inflight: Record<number, JobKind>;
  /** Readers still waiting for an answer. */
  waiting: Array<number>;
  /** The waiter ids of retries, whose demand no reader awaits; one may still be answered. */
  retried: Array<number>;
  /** Callers still waiting for an answer. */
  calling: Array<number>;
  /** Callers that left, whose posted `Abort` has not run yet. */
  left: Array<number>;
  /** Jobs still running that a close gave up on at its limit, its incarnation ended without them. */
  outlived: Array<number>;
  /** Callers whose `Abort` the cell has stepped. */
  heard: Array<number>;
  answered: Array<number>;
  /** The last jobs that ended, whose late settle or close the model replays. */
  ended: Array<number>;
  demands: number;
  calls: number;
  evicts: number;
  retries: number;
  disposes: number;
  /** Marks and agings sent: `Invalidate`, `Elapse`, and an operation's settle with `invalidate`. */
  marks: number;
}

const depth = Number(process.env["FROND_EXPLORE_DEPTH"] ?? 6);
const limits = { demands: 2, calls: 3, evicts: 2, retries: 1, disposes: 1, marks: 1 };
// The step owns no clock, so one time serves every intent that carries one.
const now = 1;

const callOf = (
  id: number,
  name: string,
  kind: Call["kind"],
  text: string,
  admission: Admission
): Call => ({
  id,
  name,
  kind,
  text,
  input: text,
  admission,
  callers: waitersOf(id),
  superseded: false,
});

const variants: ReadonlyArray<readonly [Call["kind"], string, Admission]> = [
  ["operation", "x", "queue"],
  ["operation", "x", "join"],
  ["operation", "y", "latest"],
  ["operation", "x", "reject"],
  ["refresh", "p", "latest"],
  ["refresh", "q", "latest"],
];

/** A label, the intent the cell steps (none for a move only the interpreter sees), and its effect on the world. */
type Move = readonly [label: string, intent: Intent | undefined, apply: (world: World) => void];

const movesOf = (world: World): ReadonlyArray<Move> => {
  const moves: Array<Move> = [];
  const id = world.nextId + 1;
  if (world.demands < limits.demands) {
    moves.push([
      `Demand(${id})`,
      { _tag: "Demand", waiter: id },
      (next) => {
        next.nextId = id;
        next.demands += 1;
        next.waiting.push(id);
      },
    ]);
  }
  if (world.calls < limits.calls) {
    for (const [kind, text, admission] of variants) {
      const name = kind === "refresh" ? "refresh" : "a";
      const pins: ReadonlyArray<number | undefined> =
        kind === "refresh" || admission === "queue"
          ? [undefined, world.cell.incarnation, world.cell.incarnation - 1]
          : [undefined];
      for (const incarnation of pins) {
        for (const left of admission === "join" ? [false, true] : [false]) {
          const call = callOf(id, name, kind, text, admission);
          moves.push([
            `Call(${id},${kind},${text},${admission},pin=${incarnation ?? "-"},left=${left})`,
            callIntent(call, incarnation, left),
            (next) => {
              next.nextId = id;
              next.calls += 1;
              if (left) {
                next.left.push(id);
              } else {
                next.calling.push(id);
              }
            },
          ]);
        }
      }
    }
  }
  for (const caller of world.calling) {
    // The caller leaves: its resume is gone, and its `Abort` is posted.
    moves.push([
      `Leave(${caller})`,
      undefined,
      (next) => {
        next.calling = next.calling.filter((other) => other !== caller);
        next.left.push(caller);
      },
    ]);
  }
  for (const caller of world.left) {
    moves.push([
      `Abort(${caller})`,
      { _tag: "Abort", caller },
      (next) => {
        next.left = next.left.filter((other) => other !== caller);
        if (!next.heard.includes(caller)) next.heard.push(caller);
      },
    ]);
  }
  if (world.evicts < limits.evicts) {
    moves.push([
      "Evict",
      { _tag: "Evict", reason: "Evicted" },
      (next) => {
        next.evicts += 1;
      },
    ]);
    moves.push([
      "Evict(stale)",
      { _tag: "Evict", reason: "Evicted", incarnation: world.cell.incarnation - 1 },
      (next) => {
        next.evicts += 1;
      },
    ]);
  }
  if (world.retries < limits.retries) {
    moves.push([
      `Retry(${id})`,
      { _tag: "Retry", waiter: id },
      (next) => {
        next.nextId = id;
        next.retries += 1;
        next.retried.push(id);
      },
    ]);
  }
  if (world.disposes < limits.disposes) {
    moves.push([
      "Dispose",
      { _tag: "Dispose" },
      (next) => {
        next.disposes += 1;
      },
    ]);
  }
  if (world.marks < limits.marks) {
    const mark = (next: World): void => {
      next.marks += 1;
    };
    for (const incarnation of [undefined, world.cell.incarnation, world.cell.incarnation - 1]) {
      moves.push([
        `Invalidate(pin=${incarnation ?? "-"})`,
        incarnation === undefined
          ? { _tag: "Invalidate", at: now }
          : { _tag: "Invalidate", at: now, incarnation },
        mark,
      ]);
    }
    moves.push(["Elapse(stale)", { _tag: "Elapse", stale: now, lift: false }, mark]);
    moves.push(["Elapse(lift)", { _tag: "Elapse", stale: undefined, lift: true }, mark]);
  }
  const end = (next: World, job: number): void => {
    delete next.inflight[job];
    next.outlived = next.outlived.filter((other) => other !== job);
    next.ended = [...next.ended, job].slice(-2);
  };
  for (const [text, kind] of Object.entries(world.inflight)) {
    const job = Number(text);
    if (kind === "close") {
      // A close waits for its incarnation's acquire and bodies to end, so their settles come first,
      // unless it gives up at its limit while one still runs.
      const waited = Object.entries(world.inflight)
        .filter(([other, otherKind]) => otherKind !== "close" && Number(other) < job)
        .map(([other]) => Number(other));
      moves.push([
        waited.length > 0 ? `Closed(${job},limit)` : `Closed(${job})`,
        { _tag: "Closed", job },
        (next) => {
          end(next, job);
          next.outlived = [...next.outlived, ...waited];
        },
      ]);
      continue;
    }
    moves.push([
      `Settled(${job},Success)`,
      {
        _tag: "Settled",
        at: 0,
        job,
        exit: { _tag: "Success", value: `v${job}`, exit: `ok${job}` },
      },
      (next) => end(next, job),
    ]);
    if (kind === "run" && world.marks < limits.marks) {
      // A stage the running call closed says its word while the call still runs.
      moves.push([
        `Word(${job},invalidate)`,
        { _tag: "Word", at: now, job, word: { _tag: "Invalidate" } },
        (next) => {
          next.marks += 1;
        },
      ]);
    }
    if (kind === "acquire") {
      moves.push([
        `Settled(${job},Failure)`,
        {
          _tag: "Settled",
          at: 0,
          job,
          exit: { _tag: "Failure", failure: `f${job}`, exit: `bad${job}` },
        },
        (next) => end(next, job),
      ]);
    }
    moves.push([
      `Settled(${job},Interrupted)`,
      { _tag: "Settled", at: 0, job, exit: { _tag: "Interrupted", exit: `interrupted${job}` } },
      (next) => end(next, job),
    ]);
  }
  return moves;
};

// A settle or close of a job that already ended, which the interpreter drops before the cell.
const lateMovesOf = (world: World): ReadonlyArray<readonly [label: string, intent: Intent]> =>
  world.ended.flatMap(
    (job): ReadonlyArray<readonly [string, Intent]> => [
      [
        `late Settled(${job})`,
        { _tag: "Settled", at: 0, job, exit: { _tag: "Success", value: "late", exit: "late" } },
      ],
      [`late Closed(${job})`, { _tag: "Closed", job }],
    ]
  );

const clone = (world: World): World => structuredClone(world);

const phaseName = (cell: Cell): string => {
  const { phase } = cell;
  if ("releasing" in phase && phase.releasing !== undefined) {
    return `${phase._tag}+releasing`;
  }
  if (phase._tag === "Failed" && phase.closing !== undefined) {
    return "Failed+closing";
  }
  return phase._tag;
};

interface Explored {
  readonly states: number;
  readonly problems: ReadonlyMap<string, string>;
  /** For each reached phase and intent, the orders any of its steps emitted. */
  readonly matrix: ReadonlyMap<string, ReadonlySet<Order["_tag"]>>;
}

// Before a settle of the phase's own job, the interpreter steps the `Abort` of every caller that
// left and that the cell has not heard; the posted `Abort` still runs later.
// The interpreter's settle of a phase's own job carries the callers that left whose `Abort` is
// still behind it, as the runtime does: the cell hears them leave there.
const carryLeft = (world: World, intent: Intent): Intent => {
  const { phase } = world.cell;
  if (
    intent._tag !== "Settled" ||
    (phase._tag !== "Running" && phase._tag !== "Acquiring") ||
    phase.job !== intent.job
  ) {
    return intent;
  }
  const left = world.left.filter((caller) => !world.heard.includes(caller));
  return left.length === 0 ? intent : { ...intent, left };
};

const callIntent = (call: Call, incarnation: number | undefined, left: boolean): Intent => {
  const pinned: Intent =
    incarnation === undefined ? { _tag: "Call", call } : { _tag: "Call", call, incarnation };
  return left ? { ...pinned, left: true } : pinned;
};

const explore = (): Explored => {
  const seen = new Set<string>();
  const problems = new Map<string, string>();
  const matrix = new Map<string, Set<Order["_tag"]>>();
  const note = (kind: string, trace: ReadonlyArray<string>, detail: string): void => {
    if (!problems.has(kind)) {
      problems.set(kind, `${detail}; after ${trace.join(", ")}`);
    }
  };

  const check = (
    before: World,
    world: World,
    orders: ReadonlyArray<Order>,
    trace: ReadonlyArray<string>,
    intent: Intent
  ): void => {
    for (const order of orders) {
      const to =
        order._tag === "AnswerWaiter" ? [order.to] : order._tag === "AnswerCallers" ? order.to : [];
      for (const id of to) {
        if (world.answered.includes(id)) {
          note("answered twice", trace, `${id} was answered twice`);
        }
        if (world.heard.includes(id)) {
          note(
            "answered after the cell heard it leave",
            trace,
            `${id} was answered after its Abort`
          );
        } else if (
          ![...before.left, ...before.calling, ...before.waiting, ...before.retried].includes(id)
        ) {
          note("answered unasked", trace, `${id} was answered, yet it never waited`);
        }
        world.answered.push(id);
        world.waiting = world.waiting.filter((other) => other !== id);
        world.calling = world.calling.filter((other) => other !== id);
      }
      switch (order._tag) {
        case "Acquire":
          if (
            Object.entries(world.inflight).some(
              ([job, kind]) => kind === "acquire" && !world.outlived.includes(Number(job))
            )
          ) {
            note("two acquires", trace, `acquire ${order.job} began beside another`);
          }
          world.inflight[order.job] = "acquire";
          break;
        case "Run": {
          const running = Object.entries(world.inflight).filter(
            ([job, kind]) => kind === "run" && Number(job) > world.cell.incarnation
          );
          if (running.length > 0) {
            note("two bodies", trace, `run ${order.job} began beside a body of its incarnation`);
          }
          world.inflight[order.job] = "run";
          break;
        }
        case "Close":
          world.inflight[order.job] = "close";
          break;
        case "Interrupt":
          if (world.inflight[order.job] === undefined) {
            const settling = intent._tag === "Settled" && intent.job === order.job;
            note(
              settling ? "interrupt of the job settling" : "interrupt of no job",
              trace,
              `Interrupt ${order.job} names no job in flight`
            );
          }
          break;
        default:
          break;
      }
    }
    if (intent._tag === "Invalidate" || intent._tag === "Elapse") {
      const valueless = (cell: Cell): unknown => {
        const {
          validity: _validity,
          marks: _marks,
          ...rest
        } = cell.phase as Record<string, unknown>;
        return { ...cell, phase: rest };
      };
      if (orders.length > 0 || !Bun.deepEquals(valueless(before.cell), valueless(world.cell))) {
        note(
          `${intent._tag} moved more than the valuation`,
          trace,
          `orders ${orders.map((o) => o._tag)}`
        );
      }
    }
    const { phase } = world.cell;
    const want = (job: number | undefined, kind: JobKind, what: string): void => {
      if (job !== undefined && world.inflight[job] !== kind) {
        note(`${phase._tag} names no ${what}`, trace, `${what} ${job} is not in flight`);
      }
    };
    if (phase._tag === "Acquiring") want(phase.job, "acquire", "acquire");
    if (phase._tag === "Running") want(phase.job, "run", "body");
    if (phase._tag === "Closing") want(phase.job, "close", "close");
    if (phase._tag === "Failed") want(phase.closing, "close", "close");
    if ("releasing" in phase && phase.releasing !== undefined) {
      want(phase.releasing.close, "close", "releasing close");
    }
    if (
      Object.keys(world.inflight).length === 0 &&
      (world.waiting.length > 0 || world.calling.length > 0)
    ) {
      note("stuck", trace, `no job in flight, yet ${[...world.waiting, ...world.calling]} wait`);
    }
    if (
      (phase._tag === "Ready" || phase._tag === "Empty") &&
      world.waiting.length > 0 &&
      !Object.values(world.inflight).includes("close")
    ) {
      note("value with readers waiting", trace, `${phase._tag} with readers ${world.waiting}`);
    }
  };

  const visit = (world: World, reached: number, trace: ReadonlyArray<string>): void => {
    const key = JSON.stringify(world);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    if (reached === depth) {
      return;
    }
    const from = phaseName(world.cell);
    for (const [label, intent] of lateMovesOf(world)) {
      const [cell, orders] = step(world.cell, intent, () => world.minted + 1);
      if (cell !== world.cell || orders.length > 0) {
        note(
          "late intent heard",
          [...trace, label],
          `it changed the cell or ordered ${orders.map((o) => o._tag)}`
        );
      }
    }
    for (const [label, intent, apply] of movesOf(world)) {
      const next = clone(world);
      apply(next);
      const path = [...trace, label];
      if (intent === undefined) {
        visit(next, reached + 1, path);
        continue;
      }
      const before = clone(next);
      const mint = (): number => {
        next.minted += 1;
        return next.minted;
      };
      const orders: Array<Order> = [];
      const stepped = carryLeft(next, intent);
      const [cell, stepOrders] = step(next.cell, stepped, mint);
      next.cell = cell;
      orders.push(...stepOrders);
      if (stepped._tag === "Settled") {
        next.heard.push(...(stepped.left ?? []));
      }
      const row = `${from} × ${intent._tag}`;
      const emitted = matrix.get(row) ?? new Set<Order["_tag"]>();
      for (const order of orders) {
        emitted.add(order._tag);
      }
      matrix.set(row, emitted);
      next.cell = structuredClone(next.cell);
      check(before, next, orders, path, intent);
      visit(next, reached + 1, path);
    }
  };

  visit(
    {
      cell: emptyCell,
      minted: 0,
      nextId: 0,
      inflight: {},
      waiting: [],
      retried: [],
      calling: [],
      left: [],
      outlived: [],
      heard: [],
      answered: [],
      ended: [],
      demands: 0,
      calls: 0,
      evicts: 0,
      retries: 0,
      disposes: 0,
      marks: 0,
    },
    0,
    []
  );
  return { states: seen.size, problems, matrix };
};

// Each phase and intent the exploration reaches, with every order the step makes there. A late
// settle or close is checked apart: it must change nothing, so it is not a row of its own. A row
// that is missing here is one the cell never reaches. Depth 7 reaches every row; depth 8 added
// none before the `Word` move came, and was not run since. Depth 6, the default, reaches all but
// `Failed × Settled`, a body a close gave up on that settles after its incarnation failed again,
// and three `Word` rows, each a word from a body a close waits on or gave up on.
const matrix: Record<string, Array<Order["_tag"]>> = {
  "Acquiring × Abort": [],
  "Acquiring × Call": ["AnswerCallers"],
  "Acquiring × Demand": [],
  "Acquiring × Dispose": ["AnswerCallers", "AnswerWaiter", "Close", "Ended"],
  "Acquiring × Elapse": [],
  "Acquiring × Evict": ["AnswerCallers", "AnswerWaiter", "Cascade", "Close", "Ended"],
  "Acquiring × Invalidate": [],
  "Acquiring × Retry": [],
  "Acquiring × Settled": ["AnswerCallers", "AnswerWaiter", "Close", "Committed", "Ended", "Run"],
  "Acquiring × Word": [],
  "Closing × Abort": [],
  "Closing × Call": ["AnswerCallers"],
  "Closing × Closed": ["Acquire"],
  "Closing × Demand": [],
  "Closing × Dispose": ["AnswerCallers", "AnswerWaiter"],
  "Closing × Elapse": [],
  "Closing × Evict": [],
  "Closing × Invalidate": [],
  "Closing × Retry": [],
  "Closing × Settled": [],
  "Closing × Word": [],
  "Closing+releasing × Abort": [],
  "Closing+releasing × Call": ["AnswerCallers"],
  "Closing+releasing × Closed": ["Acquire", "AnswerCallers", "Released"],
  "Closing+releasing × Demand": [],
  "Closing+releasing × Dispose": ["AnswerCallers", "AnswerWaiter"],
  "Closing+releasing × Elapse": [],
  "Closing+releasing × Evict": [],
  "Closing+releasing × Invalidate": [],
  "Closing+releasing × Retry": [],
  "Closing+releasing × Settled": ["AnswerCallers", "Released"],
  "Closing+releasing × Word": [],
  "Disposed × Abort": [],
  "Disposed × Call": ["AnswerCallers"],
  "Disposed × Closed": [],
  "Disposed × Demand": ["AnswerWaiter"],
  "Disposed × Elapse": [],
  "Disposed × Evict": [],
  "Disposed × Invalidate": [],
  "Disposed × Retry": [],
  "Disposed × Settled": [],
  "Disposed × Word": [],
  "Disposed+releasing × Abort": [],
  "Disposed+releasing × Call": ["AnswerCallers"],
  "Disposed+releasing × Closed": ["AnswerCallers", "Released"],
  "Disposed+releasing × Demand": ["AnswerWaiter"],
  "Disposed+releasing × Elapse": [],
  "Disposed+releasing × Evict": [],
  "Disposed+releasing × Invalidate": [],
  "Disposed+releasing × Retry": [],
  "Disposed+releasing × Settled": ["AnswerCallers", "Released"],
  "Disposed+releasing × Word": [],
  "Empty × Abort": [],
  "Empty × Call": ["Acquire", "AnswerCallers"],
  "Empty × Demand": ["Acquire"],
  "Empty × Dispose": [],
  "Empty × Elapse": [],
  "Empty × Evict": ["Cascade"],
  "Empty × Invalidate": [],
  "Empty × Retry": [],
  "Empty × Settled": [],
  "Empty × Word": [],
  "Failed × Abort": [],
  "Failed × Call": ["AnswerCallers"],
  "Failed × Demand": ["AnswerWaiter"],
  "Failed × Dispose": ["Ended"],
  "Failed × Elapse": [],
  "Failed × Evict": ["Cascade", "Ended"],
  "Failed × Invalidate": [],
  "Failed × Retry": ["Acquire", "Cascade", "Ended"],
  "Failed × Settled": [],
  "Failed+closing × Abort": [],
  "Failed+closing × Call": ["AnswerCallers"],
  "Failed+closing × Closed": [],
  "Failed+closing × Demand": ["AnswerWaiter"],
  "Failed+closing × Dispose": ["Ended"],
  "Failed+closing × Elapse": [],
  "Failed+closing × Evict": ["Cascade", "Ended"],
  "Failed+closing × Invalidate": [],
  "Failed+closing × Retry": ["Cascade", "Ended"],
  "Failed+closing × Settled": [],
  "Failed+closing × Word": [],
  "Ready × Abort": [],
  "Ready × Call": ["AnswerCallers", "Run"],
  "Ready × Demand": ["AnswerWaiter"],
  "Ready × Dispose": ["Close", "Ended"],
  "Ready × Elapse": [],
  "Ready × Evict": ["Cascade", "Close", "Ended"],
  "Ready × Invalidate": [],
  "Ready × Retry": [],
  "Ready × Settled": [],
  "Ready × Word": [],
  "Running × Abort": ["Interrupt"],
  "Running × Call": ["AnswerCallers", "Interrupt"],
  "Running × Demand": ["AnswerWaiter"],
  "Running × Dispose": ["AnswerCallers", "Close", "Ended"],
  "Running × Elapse": [],
  "Running × Evict": ["AnswerCallers", "Cascade", "Close", "Ended"],
  "Running × Invalidate": [],
  "Running × Retry": [],
  "Running × Settled": ["AnswerCallers", "Run"],
  "Running × Word": [],
};

describe("the cell, explored to a depth", () => {
  const explored = explore();

  test("breaks nothing the interpreter relies on", () => {
    expect(Object.fromEntries(explored.problems)).toEqual({});
  });

  test("reaches only the rows of the matrix, each with its orders", () => {
    const reached = Object.fromEntries(
      [...explored.matrix]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([row, orders]) => [row, [...orders].sort()])
    );
    if (depth >= 7) {
      expect(reached).toEqual(matrix);
      return;
    }
    if (depth === 6) {
      const {
        "Failed × Settled": _deeper,
        "Closing × Word": _closingWord,
        "Failed+closing × Word": _failedClosingWord,
        "Ready × Word": _readyWord,
        ...atSix
      } = matrix;
      expect(reached).toEqual(atSix);
      return;
    }
    // A shallower run reaches part of the matrix, never a row or an order outside it.
    for (const [row, orders] of Object.entries(reached)) {
      expect({ row, orders: orders.filter((order) => !matrix[row]?.includes(order)) }).toEqual({
        row,
        orders: [],
      });
      expect(Object.keys(matrix)).toContain(row);
    }
  });
});
