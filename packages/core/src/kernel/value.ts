// The one rule for where a cell's value lives: a phase carries it while the incarnation holds one,
// Ready and Running, and no other phase does. Every reader asks here, so the rule has one home.
import type { Phase } from "./cell";

type Valued = Extract<Phase, { readonly value: unknown }>;

/** The phase carries the cell's value. */
export const hasValue = (phase: Phase): phase is Valued =>
  phase._tag === "Ready" || phase._tag === "Running";
