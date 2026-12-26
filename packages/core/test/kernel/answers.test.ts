// Every waiter and caller is answered exactly once, and no job is interrupted twice. Seeded runs
// step one cell through random demands, calls of each admission (refreshes among them, some with
// no caller, operations pinned to the incarnation they saw, and operations whose caller left before
// they arrived, which order nothing and at most join the running call of their incarnation), callers leaving (answered ones included), evicts, retries, and the end of any job in
// flight, stale ones included; then the cell is disposed, the same intents keep coming, and every
// job ends. No id may hear twice, and once the dispose's close has ended, every id must have heard
// but a caller that left, which is never answered: its fiber is gone. A caller of a call whose body
// is running hears only from that body's own settle or from the close it ran under ending, as a
// close given up at its limit does: never while the body may still be releasing what it holds. A
// caller leaving interrupts the running call only when it was the last owner of an operation.
// After every step the inbox also keeps the insert rules `admit` holds: a reject never behind a call
// of its name, queued or running in effect, per name only the first queued call joins or supersedes, and
// no queued call of a running call's name that would have joined or superseded it.
import { describe, expect, test } from "bun:test";
import { type Admission, deserted } from "../../src/kernel/admission";
import {
  type Call,
  type Cell,
  type Exit,
  emptyCell,
  type Intent,
  type Order,
  step,
} from "../../src/kernel/cell";
import { landedAt } from "../../src/kernel/validity";
import { hasWaiter, idsOf, waitersOf } from "../../src/kernel/waiters";
import { random } from "../randomTestFixtures";

const valued = landedAt(0);

/**
 * The insert rules, checked on the inbox every step leaves: a reject never behind a call of its
 * name, queued or running in effect; per name, a latest call is the last queued and the only one it supersedes,
 * and per name and input only the first queued call joins; a running call still in effect never has
 * a queued latest call of its name, nor a queued join of its name and input.
 */
const queueBroken = (cell: Cell): string | undefined => {
  const { phase } = cell;
  if (!("inbox" in phase)) {
    return undefined;
  }
  const running = phase._tag === "Running" ? phase.call : undefined;
  const seen = new Set<string>();
  const seenInput = new Set<string>();
  for (const call of phase.inbox) {
    if (deserted(call) || call.superseded) {
      return `queued call ${call.id} has no callers or is superseded`;
    }
    const input = `${call.name}\u0000${call.text}`;
    const live = running !== undefined && running.name === call.name && !running.superseded;
    if (call.admission === "reject" && (seen.has(call.name) || (live && !deserted(running)))) {
      return `reject ${call.id} queued behind a call of its name`;
    }
    if (call.admission === "latest") {
      if (seen.has(call.name)) {
        return `latest ${call.id} queued behind a call of its name`;
      }
      if (live) {
        return `latest ${call.id} queued behind the running call of its name`;
      }
    }
    if (call.admission === "join") {
      if (seenInput.has(input)) {
        return `join ${call.id} queued behind a call of its name and input`;
      }
      if (live && running.text === call.text && !deserted(running)) {
        return `join ${call.id} queued behind the running call of its name and input`;
      }
    }
    seen.add(call.name);
    seenInput.add(input);
  }
  return undefined;
};

type Job = { readonly job: number; readonly kind: "Acquire" | "Run" | "Close" };

/**
 * How often a seed's leaves were the last owner of a running operation, and a refresh's caller, and
 * how often a call whose caller had left joined the running one, and how often one pinned to an
 * incarnation that had ended arrived while a call ran.
 */
interface Leaves {
  readonly last: number;
  readonly refresh: number;
  readonly joinedLeft: number;
  readonly pinnedLeft: number;
}

const runSeed = (seed: number): Leaves => {
  const next = random(seed);
  const pick = <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)] as T;
  let cell: Cell = emptyCell;
  let ids = 0;
  let interrupts = 0;
  let lastLeaves = 0;
  let refreshLeaves = 0;
  let joinedLeft = 0;
  let pinnedLeft = 0;
  const gone = new Set<string>();
  const heard = new Map<string, number>();
  const issued: Array<string> = [];
  const inFlight: Array<Job> = [];
  // The job each caller's call has run as, from the step that ran it.
  const ranAs = new Map<number, number>();
  let stepping: Intent | undefined;

  // The step takes each job id from here, and only for a job it starts.
  let jobs = 0;
  let minted = 0;
  const mint = (): number => {
    jobs += 1;
    minted += 1;
    return jobs;
  };

  const apply = (intent: Intent): ReadonlyArray<Order> => {
    minted = 0;
    const [after, orders] = step(cell, intent, mint);
    stepping = intent;
    cell = after;
    const broken = queueBroken(cell);
    if (broken !== undefined) {
      throw new Error(`seed ${seed}: ${broken}`);
    }
    const started = orders.filter(
      (order) => order._tag === "Acquire" || order._tag === "Run" || order._tag === "Close"
    ).length;
    if (minted !== started || started > 1) {
      throw new Error(
        `seed ${seed}: a ${intent._tag} took ${minted} ids and started ${started} jobs`
      );
    }
    for (const order of orders) {
      carry(order);
    }
    if (cell.phase._tag === "Running") {
      for (const caller of idsOf(cell.phase.call.callers)) {
        ranAs.set(caller, cell.phase.job);
      }
    }
    return orders;
  };
  // A caller whose call's body runs as a job still in flight hears only from that job's settle or
  // from a close ending.
  const answeredEarly = (caller: number): boolean => {
    const job = ranAs.get(caller);
    if (job === undefined || !inFlight.some((each) => each.kind === "Run" && each.job === job)) {
      return false;
    }
    switch (stepping?._tag) {
      case "Settled":
        return stepping.job !== job;
      case "Closed":
        return false;
      default:
        return true;
    }
  };
  const hear = (key: string): void => {
    const count = (heard.get(key) ?? 0) + 1;
    heard.set(key, count);
    if (count > 1) {
      throw new Error(`seed ${seed}: ${key} answered ${count} times`);
    }
  };
  const carry = (order: Order): void => {
    switch (order._tag) {
      case "Acquire":
      case "Run":
      case "Close":
        inFlight.push({ job: order.job, kind: order._tag });
        return;
      case "Interrupt":
        interrupts += 1;
        hear(`${order._tag} ${order.job}`);
        return;
      case "AnswerWaiter":
        hear(`waiter ${order.to}`);
        return;
      case "AnswerCallers":
        for (const to of order.to) {
          hear(`caller ${to}`);
          if (answeredEarly(to)) {
            throw new Error(
              `seed ${seed}: caller ${to} answered by ${stepping?._tag} while its body ran`
            );
          }
        }
        return;
      default:
        return;
    }
  };
  const exitOf = (): Exit =>
    pick<Exit>([
      { _tag: "Success", value: 1, exit: "ok" },
      { _tag: "Failure", failure: "f", exit: "f" },
      { _tag: "Interrupted", exit: "i" },
    ]);
  const settleOne = (): void => {
    const [done] = inFlight.splice(Math.floor(next() * inFlight.length), 1);
    if (done === undefined) {
      return;
    }
    if (done.kind === "Close") {
      apply({ _tag: "Closed", job: done.job });
      return;
    }
    apply({ _tag: "Settled", at: 0, job: done.job, exit: exitOf() });
  };

  const turn = (): void => {
    const choice = pick([
      "demand",
      "call",
      "call",
      "abort",
      "abort",
      "settle",
      "settle",
      "settle",
      "evict",
      "retry",
    ]);
    switch (choice) {
      case "demand":
        ids += 1;
        issued.push(`waiter ${ids}`);
        apply({ _tag: "Demand", waiter: ids });
        break;
      case "call": {
        ids += 1;
        const refresh = next() < 0.3;
        const listened = !refresh || next() < 0.7;
        // An operation whose caller left before its job ran, which the runtime still posts.
        const left = !refresh && next() < 0.15;
        if (left) {
          gone.add(`caller ${ids}`);
        } else if (listened) {
          issued.push(`caller ${ids}`);
        }
        const admission = refresh
          ? "latest"
          : pick<Admission>(["queue", "join", "latest", "reject"]);
        const before = cell;
        const made: Call = {
          id: ids,
          name: refresh ? "refresh" : pick(["a", "b"]),
          text: pick(["x", "y"]),
          input: undefined,
          admission,
          callers: listened ? waitersOf(ids) : waitersOf(),
          superseded: false,
          invalidates: false,
          kind: refresh ? "refresh" : "operation",
        };
        // A dependent's operation is pinned to the incarnation it saw, the current one or the one
        // before.
        const pinned = !refresh && next() < 0.3;
        const incarnation = pinned ? cell.incarnation - (next() < 0.5 ? 1 : 0) : undefined;
        const posted: Extract<Intent, { readonly _tag: "Call" }> =
          incarnation === undefined
            ? { _tag: "Call", call: made }
            : { _tag: "Call", call: made, incarnation };
        const placed = apply(left ? { ...posted, left: true } : posted);
        // A call whose caller left orders nothing: at most it joins the running call, and only
        // when it is pinned to no incarnation or to the one that is running.
        if (left) {
          const { phase } = cell;
          const joined =
            phase._tag === "Running" &&
            before.phase._tag === "Running" &&
            phase.inbox === before.phase.inbox &&
            hasWaiter(phase.call.callers, ids);
          const elsewhere = incarnation !== undefined && incarnation !== before.incarnation;
          if (placed.length > 0 || (cell !== before && (!joined || elsewhere))) {
            throw new Error(`seed ${seed}: call ${ids}, its caller gone, changed the cell`);
          }
          joinedLeft += joined ? 1 : 0;
          pinnedLeft += elsewhere && before.phase._tag === "Running" ? 1 : 0;
        }
        break;
      }
      case "abort":
        if (ids > 0) {
          const caller = 1 + Math.floor(next() * ids);
          const { phase } = cell;
          const running = phase._tag === "Running" ? phase.call : undefined;
          gone.add(`caller ${caller}`);
          const before = interrupts;
          apply({ _tag: "Abort", caller });
          // Only the last owner of a running operation ends it by leaving; a refresh never ends so.
          const ends =
            running !== undefined &&
            running.kind === "operation" &&
            !running.superseded &&
            running.callers.size === 1 &&
            hasWaiter(running.callers, caller);
          if (interrupts - before !== (ends ? 1 : 0)) {
            throw new Error(`seed ${seed}: leaving ${caller} interrupted ${interrupts - before}`);
          }
          lastLeaves += ends ? 1 : 0;
          refreshLeaves +=
            running?.kind === "refresh" && hasWaiter(running.callers, caller) ? 1 : 0;
        }
        break;
      case "settle":
        settleOne();
        break;
      case "evict":
        apply({ _tag: "Evict", reason: "Evicted" });
        break;
      case "retry": {
        ids += 1;
        // Only a retry during the failed attempt's close places its demand, which is then answered.
        const { phase } = cell;
        if (phase._tag === "Failed" && phase.closing !== undefined) {
          issued.push(`waiter ${ids}`);
        }
        apply({ _tag: "Retry", waiter: ids });
        break;
      }
    }
  };

  for (let count = 0; count < 60; count += 1) {
    turn();
  }
  apply({ _tag: "Dispose" });
  for (let count = 0; count < 20; count += 1) {
    turn();
  }
  while (inFlight.length > 0) {
    settleOne();
  }
  expect(cell.phase).toEqual({ _tag: "Disposed" });
  const unheard = issued.filter((key) => heard.get(key) !== 1 && !gone.has(key));
  expect(unheard, `seed ${seed}`).toEqual([]);
  return { last: lastLeaves, refresh: refreshLeaves, joinedLeft, pinnedLeft };
};

describe("answers", () => {
  test("every waiter and caller is answered exactly once, over 500 seeded runs", () => {
    let last = 0;
    let refresh = 0;
    let joinedLeft = 0;
    let pinnedLeft = 0;
    for (let seed = 1; seed <= 500; seed += 1) {
      const leaves = runSeed(seed);
      last += leaves.last;
      refresh += leaves.refresh;
      joinedLeft += leaves.joinedLeft;
      pinnedLeft += leaves.pinnedLeft;
    }
    // The seeds reach both kinds of leave the run checks.
    expect(last).toBeGreaterThan(0);
    expect(refresh).toBeGreaterThan(0);
    expect(joinedLeft).toBeGreaterThan(0);
    expect(pinnedLeft).toBeGreaterThan(0);
  });
});

// One job owns the call slot at a time: from its `Run` order until its own `Settled` while it runs,
// or until the `Released` order that names it once its incarnation ended under it. An exhaustive
// walk from a ready cell takes every intent a cell admits, stale settles and closes included, and
// checks at every edge that no `Run` starts while another job owns the slot, that a `Released`
// names the owner, that the owner the orders leave is the one the next cell names, and that a
// `Close` ordered while a job owns the slot names that job in `releasing`, under that close. An
// interpreter that keeps one record per job can therefore consume it exactly once, at one of those
// two points, and a later close never waits on an earlier incarnation's call.

/** The job that owns the call slot: the running call's, or the releasing call's. */
const slotOwner = (cell: Cell): number | undefined => {
  const { phase } = cell;
  if (phase._tag === "Running") {
    return phase.job;
  }
  return "releasing" in phase ? phase.releasing?.job : undefined;
};

/** A call of `admission` placed by `id`, as an operation or as the refresh. */
const callBy = (
  id: number,
  admission: Admission,
  text: string,
  kind: "operation" | "refresh"
): Intent => ({
  _tag: "Call",
  call: {
    id,
    name: kind === "refresh" ? "refresh" : admission,
    kind,
    text,
    input: text,
    admission,
    callers: waitersOf(id),
    superseded: false,
    invalidates: false,
  },
});

/**
 * Every intent the walk takes from `cell`, with `id` as the next waiter or caller and `jobs` jobs
 * started so far.
 */
const intentsFrom = (cell: Cell, id: number, jobs: number): ReadonlyArray<Intent> => {
  const { phase } = cell;
  const intents: Array<Intent> = [
    { _tag: "Demand", waiter: id },
    { _tag: "Evict", reason: "Evicted" },
    { _tag: "Dispose" },
    { _tag: "Retry", waiter: id },
  ];
  for (const admission of ["join", "queue", "reject", "latest"] as const) {
    for (const text of ["x", "y"]) {
      intents.push(callBy(id, admission, text, "operation"));
    }
  }
  for (const text of ["x", "y"]) {
    intents.push(callBy(id, "latest", text, "refresh"));
  }
  const callers: Array<number> = [];
  if (phase._tag === "Running") {
    callers.push(...idsOf(phase.call.callers));
  }
  if ("inbox" in phase) {
    for (const queued of phase.inbox) {
      callers.push(...idsOf(queued.callers));
    }
  }
  if ("releasing" in phase && phase.releasing !== undefined) {
    callers.push(...idsOf(phase.releasing.callers));
  }
  for (const caller of callers) {
    intents.push({ _tag: "Abort", caller });
  }
  const job = phase._tag === "Acquiring" ? phase.job : slotOwner(cell);
  if (job !== undefined) {
    intents.push(
      { _tag: "Settled", at: 0, job, exit: { _tag: "Success", value: 1, exit: 1 } },
      { _tag: "Settled", at: 0, job, exit: { _tag: "Interrupted", exit: 0 } },
      { _tag: "Settled", at: 0, job, exit: { _tag: "Failure", failure: 0, exit: 0 } }
    );
  }
  const close =
    phase._tag === "Closing"
      ? phase.job
      : phase._tag === "Failed"
        ? phase.closing
        : phase._tag === "Disposed"
          ? phase.releasing?.close
          : undefined;
  if (close !== undefined) {
    intents.push({ _tag: "Closed", job: close });
  }
  // A settle and a close of an earlier job arrive late, and the step refuses them.
  const stale = Math.max(0, jobs - 2);
  intents.push(
    { _tag: "Settled", at: 0, job: stale, exit: { _tag: "Success", value: 1, exit: 1 } },
    { _tag: "Closed", job: stale }
  );
  return intents;
};

describe("the call slot", () => {
  test("one job owns the slot through handoff, release and late settles, on every reachable step", () => {
    let releases = 0;
    let handoffs = 0;
    let closesWithOwner = 0;
    const seen = new Set<string>();
    const start: Cell = {
      ...emptyCell,
      incarnation: 1,
      phase: { _tag: "Ready", value: 1, ...valued },
    };
    const walk = (cell: Cell, id: number, jobs: number): void => {
      const key = JSON.stringify([cell, id, jobs]);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      for (const intent of intentsFrom(cell, id, jobs)) {
        let started = jobs;
        const [next, orders] = step(cell, intent, () => {
          started += 1;
          return started;
        });
        const edge = JSON.stringify({ cell, intent, next, orders });
        let owner = slotOwner(cell);
        // The running call's own settle frees the slot; any other settle leaves it as it was.
        if (intent._tag === "Settled" && cell.phase._tag === "Running" && intent.job === owner) {
          owner = undefined;
        }
        for (const order of orders) {
          if (order._tag === "Released") {
            if (owner !== order.job) {
              throw new Error(`Released names job ${order.job}, not the owner ${owner}: ${edge}`);
            }
            owner = undefined;
            releases += 1;
          }
          if (order._tag === "Run") {
            if (owner !== undefined) {
              throw new Error(`Run ${order.job} while job ${owner} owns the slot: ${edge}`);
            }
            if (cell.phase._tag === "Running") {
              handoffs += 1;
            }
            owner = order.job;
          }
          if (order._tag === "Close" && owner !== undefined) {
            closesWithOwner += 1;
            const releasing = "releasing" in next.phase ? next.phase.releasing : undefined;
            if (releasing?.job !== owner || releasing.close !== order.job) {
              throw new Error(`Close ${order.job} does not name its owner ${owner}: ${edge}`);
            }
          }
        }
        if (owner !== slotOwner(next)) {
          throw new Error(`the orders leave owner ${owner}, the cell names another: ${edge}`);
        }
        if (id < 7 && (!("inbox" in next.phase) || next.phase.inbox.length <= 1)) {
          walk(next, id + 1, started);
        }
      }
    };
    walk(start, 1, 1);
    // Each kind of edge the property is about was walked at least once.
    expect({
      releases: releases > 0,
      handoffs: handoffs > 0,
      closesWithOwner: closesWithOwner > 0,
    }).toEqual({
      releases: true,
      handoffs: true,
      closesWithOwner: true,
    });
  }, 15000);
});
