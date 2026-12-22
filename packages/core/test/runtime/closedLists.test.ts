// Two closed lists that keep the runtime's lifecycle in the kernel: the fields an instance's shared
// state may hold, checked by the typecheck, and the runtime files that may read the kernel cell's
// phase, checked by a scan of the source. A field or a reader outside its list fails here, so a
// new one is added to its list on purpose, with its reason.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InstanceState } from "../../src/runtime/instanceState";

/**
 * The fields an instance's shared state may hold. Its lifecycle is the kernel cell's, and the rest
 * is what the instance was made from, its views, its validity, its params, the resume tables of
 * its waiters and callers, `calls`, the one record of each running call, and `unheard`, the answer
 * an acquire's defect was given by, which owes a log until a reader or caller hears it, since no
 * other record outlives the separate jobs those answers are delivered in. Two fields track jobs
 * the cell has yet to see. `pendingAborts` counts departures so a settle need only look for
 * missing callers while one is pending. `postedRefresh` lets readers of one incarnation share
 * an automatic refresh until its job places it in the lane. Left out on purpose:
 * `held`, `evicted`, `gone` and `closes`, which an instance that is the one record of its key has
 * no use for; and `staleAt`, `heldAt` and `currentFrom`, which are one validity value,
 * `validity`.
 */
type InstanceField =
  | "options"
  | "self"
  | "realm"
  | "scheduler"
  | "context"
  | "channels"
  | "trace"
  | "spans"
  | "reports"
  | "asValue"
  | "operations"
  | "stateBox"
  | "paramsBox"
  | "paramsState"
  | "refreshBox"
  | "busyBox"
  | "landedBox"
  | "clock"
  | "rule"
  | "validityProjection"
  | "validity"
  | "staleMarks"
  | "postedRefresh"
  | "watching"
  | "cell"
  | "current"
  | "params"
  | "lastRefresh"
  | "landed"
  | "nextId"
  | "pendingAborts"
  | "unheard"
  | "waiting"
  | "calling"
  | "calls"
  | "dependents";

/** Each field of the shared state outside the list, which the typecheck refuses by name. */
const outsideTheList: Record<Exclude<keyof InstanceState<unknown>, InstanceField>, never> = {};

/**
 * The runtime files that may read the kernel cell's phase. Each one derives a view from the phase,
 * or makes a decision the kernel cannot make for one cell, named here; any other decision on the
 * phase is the kernel's. The scan sees files, not reads, so a listed file's reason names every
 * read it may keep. A file whose read goes away may stay listed until somebody removes it.
 */
const phaseReaders: Readonly<Record<string, string>> = {
  "answer.ts": "the answer a waiter is given, a view of the phase",
  "call.ts": "the value a call's body starts on, a view of the running phase",
  "incarnation.ts": "the value a live body starts on, a view of the phase",
  "inspection.ts": "what `inspect` shows, a view of the phase",
  "instance.ts": "the failure a node instance reports, a view of the phase",
  "instanceState.ts": "the state, refresh state, busy and landed time a handle reads, views",
  "job.ts":
    "the resident set and the per-life reset, which follow the phase at the one place the cell is assigned",
  "landing.ts": "the params and kind of the call that lands, a view of the running phase",
  "refreshRouting.ts":
    "where a refresh goes: a refresh of a node whose dependency failed retries that dependency first, and a step over one cell cannot retry another",
  "validity.ts":
    "whether a value has gone stale and needs a refresh, which judges the value's age, a time the kernel does not know",
};

/** A read of the cell's phase: `cell.phase`, or `phase` taken from a cell by destructuring. */
const readsPhase = /\bcell\.phase\b|\{[^}]*\bphase\b[^}]*\}\s*=\s*[\w.#]*\bcell\b/;

describe("the closed lists", () => {
  test("the instance's shared state holds no field outside its list", () => {
    expect(Object.keys(outsideTheList)).toEqual([]);
  });

  test("only the listed runtime files read the kernel cell's phase", () => {
    const folder = fileURLToPath(new URL("../../src/runtime/", import.meta.url));
    const readers = readdirSync(folder)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) => readsPhase.test(readFileSync(`${folder}${name}`, "utf8")))
      .sort();
    expect(readers.filter((name) => !(name in phaseReaders))).toEqual([]);
  });
});
