// What a test imports from core: `@frondruntime/core/testing`.
import { replace } from "./replacement";
import { ready, settle, start } from "./testing/testing";

export type {
  ReadyContext,
  Replacement,
  TestingOptions,
  TestRuntime,
} from "./testing/testing";

/**
 * Test runtimes: `yield* Testing.start({ replace })` starts one in the caller's context, which
 * collects its events; `Testing.replace(Original, Fake)` runs a fake of the same shape in an
 * original's place, and `Testing.ready(Original, make)` one ready with the value `make` answers.
 * `yield* Testing.settle(runtime)` waits until the runtime has no work left to end.
 */
export const Testing = { start, replace, ready, settle } as const;
