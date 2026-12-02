// Every waiter and caller is answered exactly once, and no job is interrupted twice. Seeded runs
// step one cell through random demands, withdraws, calls of each admission, aborts of any caller
// (answered ones included), evicts, retries, and the end of any job in flight, stale ones included;
// then the cell is disposed, the same intents keep coming, and every job ends. No id may hear
// twice, and once the dispose's close has ended, every id must have heard.
// After every step the inbox also keeps the insert rules `admit` holds: a reject never behind a call
// of its name, queued or running in effect, per name only the first queued call joins or supersedes, and
// no queued call of a running call's name that would have joined or superseded it.
import { describe, expect, test } from "bun:test";
import type { Admission } from "../../src/kernel/admission";
import {
  type Cell,
  type Exit,
  emptyCell,
  type Intent,
  type Order,
  step,
} from "../../src/kernel/cell";
import { random } from "../randomTestFixtures";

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
    if (call.callers.length === 0 || call.superseded) {
      return `queued call ${call.id} has no callers or is superseded`;
    }
    const input = `${call.name}\u0000${call.text}`;
    const live = running !== undefined && running.name === call.name && !running.superseded;
    if (
      call.admission === "reject" &&
      (seen.has(call.name) || (live && running.callers.length > 0))
    ) {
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
      if (live && running.text === call.text && running.callers.length > 0) {
        return `join ${call.id} queued behind the running call of its name and input`;
      }
    }
    seen.add(call.name);
    seenInput.add(input);
  }
  return undefined;
};

type Job = { readonly job: number; readonly kind: "Acquire" | "Run" | "Close" };

const runSeed = (seed: number): void => {
  const next = random(seed);
  const pick = <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)] as T;
  let cell: Cell = emptyCell;
  let ids = 0;
  const heard = new Map<string, number>();
  const issued: Array<string> = [];
  const inFlight: Array<Job> = [];

  const apply = (intent: Intent): void => {
    const [after, orders] = step(cell, intent);
    cell = after;
    const broken = queueBroken(cell);
    if (broken !== undefined) {
      throw new Error(`seed ${seed}: ${broken}`);
    }
    for (const order of orders) {
      carry(order);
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
        hear(`${order._tag} ${order.job}`);
        return;
      case "AnswerWaiter":
        hear(`waiter ${order.to}`);
        return;
      case "AnswerCaller":
        hear(`caller ${order.to}`);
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
    apply({ _tag: "Settled", job: done.job, exit: exitOf() });
  };

  const turn = (): void => {
    const choice = pick([
      "demand",
      "withdraw",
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
      case "withdraw":
        if (ids > 0) {
          apply({ _tag: "Withdraw", waiter: 1 + Math.floor(next() * ids) });
        }
        break;
      case "call": {
        ids += 1;
        issued.push(`caller ${ids}`);
        const admission = pick<Admission>(["queue", "join", "latest", "reject"]);
        apply({
          _tag: "Call",
          call: {
            id: ids,
            name: pick(["a", "b"]),
            text: pick(["x", "y"]),
            input: undefined,
            admission,
            callers: [ids],
            superseded: false,
          },
        });
        break;
      }
      case "abort":
        if (ids > 0) {
          apply({ _tag: "Abort", caller: 1 + Math.floor(next() * ids) });
        }
        break;
      case "settle":
        settleOne();
        break;
      case "evict":
        apply({ _tag: "Evict", reason: "Evicted" });
        break;
      case "retry":
        apply({ _tag: "Retry" });
        break;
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
  const unheard = issued.filter((key) => heard.get(key) !== 1);
  expect(unheard, `seed ${seed}`).toEqual([]);
};

describe("answers", () => {
  test("every waiter and caller is answered exactly once, over 500 seeded runs", () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      runSeed(seed);
    }
  });
});
