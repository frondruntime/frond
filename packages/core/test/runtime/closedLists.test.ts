// Closed lists that keep the runtime's lifecycle in the kernel: the fields an instance's shared
// state may hold, checked by the typecheck, and the runtime files that may read the kernel cell's
// phase, the value's validity the cell holds, or the callers' resume table, checked by a scan of
// the source. A field or a reader outside its list fails here, so a new one is added to its list
// on purpose, with its reason.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InstanceState } from "../../src/runtime/instanceState";

/**
 * The fields an instance's shared state may hold. Its lifecycle is the kernel cell's, and the rest
 * is what the instance was made from, its views, its validity rule, its params, the resume tables of
 * its waiters and callers, `calls`, the one record of each running call, and `unheard`, the answer
 * an acquire's defect was given by, which owes a log until a reader or caller hears it, since no
 * other record outlives the separate jobs those answers are delivered in. `deriving` and `resolved`
 * hold, by call id, the function a refresh was handed and the params it computed as its turn came,
 * which a call keeps no field for, since the kernel takes a call's input as it is placed and a
 * refresh handed a function has none until then. One field tracks a job
 * the cell has yet to see: `postedRefresh` lets readers of one incarnation share
 * an automatic refresh until its job places it in the lane. Left out on purpose:
 * `held`, `evicted`, `gone` and `closes`, which an instance that is the one record of its key has
 * no use for; and `staleAt`, `heldAt` and `currentFrom`, which are one validity value, held by the
 * cell with the value.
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
  | "revisionBox"
  | "aimedBox"
  | "aimedState"
  | "clock"
  | "rule"
  | "validityProjection"
  | "postedRefresh"
  | "watching"
  | "cell"
  | "current"
  | "params"
  | "lastRefresh"
  | "landed"
  | "revision"
  | "nextId"
  | "unheard"
  | "waiting"
  | "calling"
  | "deriving"
  | "resolved"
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
  "instanceState.ts":
    "the state, refresh state, busy, landed time and aimed params a handle reads, views, and which refreshes handed a function are still in the lane",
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

/**
 * The runtime files that may read the validity the cell holds with its value. The kernel decides
 * every change of it; a reader only shows it or acts on what it is now.
 */
const validityReaders: Readonly<Record<string, string>> = {
  "instanceState.ts": "the validity a handle reads, a view",
  "validity.ts":
    "whether a stale value is owed an automatic refresh, which only the runtime can post",
};

/** A read of the validity on a phase: `phase.validity`. */
const readsValidity = /\bphase\.validity\b/;

/**
 * The runtime files that may read `calling`, the table of each caller's resume. The cell is the one
 * record of who owns a call; this table only says whose fiber still waits to be resumed.
 */
const callingReaders: Readonly<Record<string, string>> = {
  "answer.ts": "delivery resumes a caller only while its resume is there",
  "call.ts": "a call's body runs under its placer's context, taken from the placer's resume",
  "instanceState.ts": "a caller's resume is added as it calls and removed as it leaves",
  "job.ts":
    "a settle carries the callers whose resume is gone, since their queued `Abort` runs after it",
};

/** A read of the callers' resume table: `.calling`. */
const readsCalling = /\.calling\b/;

/** The runtime files whose source `reads` matches, sorted. */
const readersOf = (reads: RegExp): ReadonlyArray<string> => {
  const folder = fileURLToPath(new URL("../../src/runtime/", import.meta.url));
  return readdirSync(folder)
    .filter((name) => name.endsWith(".ts"))
    .filter((name) => reads.test(readFileSync(`${folder}${name}`, "utf8")))
    .sort();
};

describe("the closed lists", () => {
  test("the instance's shared state holds no field outside its list", () => {
    expect(Object.keys(outsideTheList)).toEqual([]);
  });

  test("only the listed runtime files read the kernel cell's phase", () => {
    expect(readersOf(readsPhase).filter((name) => !(name in phaseReaders))).toEqual([]);
  });

  test("only the listed runtime files read the validity the cell holds", () => {
    expect(readersOf(readsValidity).filter((name) => !(name in validityReaders))).toEqual([]);
  });

  test("only the listed runtime files read the callers' resume table", () => {
    expect(readersOf(readsCalling).filter((name) => !(name in callingReaders))).toEqual([]);
  });
});
