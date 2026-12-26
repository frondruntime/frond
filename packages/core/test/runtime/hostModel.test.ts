// A seeded model of the host events around a close that gives up at its limit, on the test clock
// with a one-second close limit. One singleton node counts its incarnations and records each one
// whose scope it releases, and its live body notes its incarnation for as long as it runs. Its
// `hold` operation adds a cleanup that waits on a gate of the call's own, which the model opens
// only when it chooses, so that cleanup outlasts any close until then; its `ping` operation
// returns at once. Its `stage` operation stages its caller's token into a box of tokens in a
// journal stage, then waits on a callback of the call's own, which the model resumes as an outside
// event would, so the body ends in that same turn. Its `share` operation, under `join` admission
// and with no input, counts its runs, records that it started and whether it ended, waits on a
// callback of the call's own that the model resumes as it does `stage`'s, and answers its run
// number. Each step, from the seed: a caller calls
// `hold`, `ping`, `stage` or `share`, a caller leaves, the host evicts the node or reads it, the
// clock passes the close limit, the oldest closed gate opens (a hung cleanup finishes late), the
// latest running `share` body is resumed and so is the latest running `stage` body, alone or with
// its caller leaving just before or after with no turn between, `share` callers change over while
// a `share` body runs unresumed (three to five new callers or leaves in one burst with no turn
// between, never leaving no `share` caller pending), or the turns pass. Then the runtime stops,
// the clock passing the limit between turns until the stop returns, within a bound.
// Each run checks:
// 1. In the event stream the stop completes, `seq` counts up from 1 with no gap, every
//    `CallStarted` has exactly one `CallEnded` with the same incarnation and job, and no
//    `CallEnded` comes without its start; likewise every `LiveStarted` has exactly one `LiveEnded`
//    with the same incarnation and run, and no `LiveEnded` comes without its start.
// 2. A close is reported as an overrun only for an incarnation in which some `hold` body's gate
//    was still closed when that close gave up: an incarnation in which nothing hung never overruns.
// 3. When the stop has returned, before the remaining gates open, every incarnation acquired in
//    which no cleanup is still hung has released its scope.
// 4. Once every gate is open and the turns have run, every incarnation acquired has released its
//    scope exactly once.
// 5. Every caller and every reader has been answered by the time the stop returned.
// 6. After each step's turns, and after each clock step and stop round, the live body of at most
//    one incarnation is running.
// 7. After each step, and once every gate is open and the turns have run, a `stage` caller answered
//    with success has its token in the box, and a token is in the box only if its stage's section
//    ended: a stage whose section ended lands, whoever left after, and a call whose every caller
//    left before its section ended lands nothing.
// 8. Once every caller has been answered, the callers of each `share` burst that were pending at
//    any moment of it and were answered with success got the run number of the `share` body that
//    was running clean when the burst began: a call keeps its one body while its callers change
//    over, as long as some caller waits at every moment. A body runs clean from its first line,
//    if some `share` caller is pending then and every evict the model forked has returned, until
//    the model's count of pending `share` callers reaches zero, the model forks an evict, the
//    model resumes it, or the stop begins: a caller that arrives after the last one left may
//    rightly get a new body, a body that starts while an evict has not returned may belong to the
//    incarnation that evict ends, and an evict or a stop ends the incarnation, so after any of
//    these the callers still pending need not wait on this body. A burst runs only on a clean
//    body.
// Across the seeds, at least one close gives up, at least one close of a later incarnation starts
// after an earlier one gave up while that one's cleanup still hangs, at least one run stops with
// a cleanup still hung, at least one close gives up on an incarnation whose live body had
// started, at least one `stage` caller leaves in the turn its body is resumed, and at least one
// `share` burst ends with every caller pending when it began gone, a caller that arrived in it
// gone, and a caller that arrived in it still pending. A failure names its seed and the
// invariant, so it replays.
import { describe, expect, test } from "bun:test";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { random } from "../randomTestFixtures";

const seedCount = 100;
const stepCount = 30;
/** The runtime's close limit, which a clock step passes at once. */
const closeLimit = "1 second";
/** How many times the stop's turns and clock steps may alternate before it must have returned. */
const stopRounds = 10;

/** How often the seed picks each host event. */
const weights = {
  hold: 3,
  ping: 2,
  stage: 2,
  leave: 1,
  evict: 2,
  read: 2,
  clock: 2,
  open: 1,
  finish: 2,
  share: 4,
  overlap: 8,
  turns: 2,
} as const;
type HostEvent = keyof typeof weights;
const hostEvents = Object.keys(weights) as ReadonlyArray<HostEvent>;
const totalWeight = hostEvents.reduce((sum, event) => sum + weights[event], 0);

/** What the seeds reached, counted where it happens and checked once every seed ran. */
const reached = {
  /** Closes that gave up at their limit. */
  giveUps: 0,
  /** Closes of a later incarnation started while an earlier one that gave up still hangs. */
  closesBehindHung: 0,
  /** Runs whose stop returned with a cleanup still hung. */
  stopsWithHung: 0,
  /** Closes that gave up on an incarnation whose live body had started. */
  giveUpsWithLive: 0,
  /** `stage` callers that left, still waiting, in the turn their body was resumed. */
  leavesAtFinish: 0,
  /**
   * `share` bursts in which every caller pending when the burst began left in it, a caller that
   * arrived in it left in it, and a caller that arrived in it is still pending when it ends.
   */
  changeovers: 0,
};

/** A `stage` body that started: its caller's token, and how to resume the callback it waits on. */
interface Stage {
  readonly token: number;
  readonly resume: () => void;
  opened: boolean;
}

/**
 * A `share` body that started: its run number, how to resume the callback it waits on, whether it
 * ended, and whether it runs clean, so the callers pending must be waiting on it.
 */
interface Share {
  readonly run: number;
  readonly resume: () => void;
  opened: boolean;
  ended: boolean;
  clean: boolean;
}

/** A `hold` body that started: its incarnation, and the gate its cleanup waits on. */
interface Hold {
  readonly incarnation: number;
  readonly gate: Deferred.Deferred<void>;
  opened: boolean;
}

/**
 * What names an incarnation, as an event, a report's `node` or an `inspect` entry carries it: its
 * node, by `node` or by `name`; its key text, which a report leaves out and a singleton's is `""`;
 * and its incarnation.
 */
interface Named {
  readonly node?: string;
  readonly name?: string;
  readonly keyText?: string;
  readonly incarnation: number;
}

/** The one name of an incarnation, the same whichever of its events, reports or entries gave it. */
const placeOf = (named: Named): string =>
  [named.node ?? named.name, named.keyText ?? "", named.incarnation].join(" ");

const turns = (count: number) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < count; turn += 1) {
      yield* Effect.yieldNow;
    }
  });

/** Runs one seed and answers every invariant it broke, each naming the seed. */
const runSeed = (seed: number): Promise<ReadonlyArray<string>> =>
  Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const next = random(seed);
        const broken: Array<string> = [];
        const breaks = (invariant: number, detail: string): void => {
          broken.push(`seed ${seed}: invariant ${invariant}: ${detail}`);
        };
        let incarnations = 0;
        const released: Array<number> = [];
        const holds: Array<Hold> = [];
        const stages: Array<Stage> = [];
        // The tokens whose stage's section ended, which alone may land.
        const sectionsEnded = new Set<number>();
        const shares: Array<Share> = [];
        let shareRuns = 0;
        // The incarnations whose live body started, and those whose live body's fiber has not
        // ended yet.
        const livened = new Set<number>();
        const running = new Set<number>();
        // The model counts incarnations itself, and maps each to the name its events, reports and
        // `inspect` give it, so a count is found from any of them.
        const counted = new Map<string, number>();
        const countedOf = (named: Named) => counted.get(placeOf(named));
        class Session extends Frond.Node(
          {
            name: "Session",
            key: Frond.Key.singleton(),
            result: Frond.Result.type<number>(),
          },
          {
            acquire: Frond.Acquire(
              function* () {
                // Counted and registered together, so every incarnation counted releases.
                return yield* Effect.acquireRelease(
                  Effect.sync(() => {
                    incarnations += 1;
                    // The instance acquiring is the one entry of this node still pending.
                    const acquiring = runtime
                      .inspect()
                      .filter((entry) => entry.node === "Session" && entry.state === "Pending");
                    if (acquiring.length !== 1 || acquiring[0] === undefined) {
                      throw new Error(`seed ${seed}: ${acquiring.length} instances acquiring`);
                    }
                    counted.set(placeOf(acquiring[0]), incarnations);
                    return incarnations;
                  }),
                  (mine) =>
                    Effect.sync(() => {
                      released.push(mine);
                    })
                );
              },
              { timeout: "5 seconds" }
            ),
            live: Frond.Live(function* (ctx) {
              const mine = ctx.result;
              livened.add(mine);
              running.add(mine);
              yield* Effect.ensuring(
                Effect.never,
                Effect.sync(() => {
                  running.delete(mine);
                })
              );
            }),
            operations: {
              hold: Frond.Operation(
                function* (ctx) {
                  const gate = yield* Deferred.make<void>();
                  holds.push({ incarnation: ctx.result, gate, opened: false });
                  // Its cleanup waits until the model opens its gate.
                  yield* Effect.addFinalizer(() => Deferred.await(gate));
                  yield* Effect.never;
                },
                { admission: "queue", timeout: "unbounded" }
              ),
              ping: Frond.Operation(
                function* () {
                  yield* Effect.void;
                },
                { admission: "queue", timeout: "unbounded" }
              ),
              stage: Frond.Operation(
                function* (_ctx, token: number) {
                  return yield* Frond.Journal.stage((stage) =>
                    Effect.gen(function* () {
                      yield* Frond.Journal.update(stage, (read, write) => {
                        write(tokens, [...read(tokens), token]);
                      });
                      yield* Effect.callback<void>((resume) => {
                        stages.push({ token, resume: () => resume(Effect.void), opened: false });
                      });
                      sectionsEnded.add(token);
                    })
                  );
                },
                { admission: "queue", timeout: "unbounded" }
              ),
              share: Frond.Operation(
                function* () {
                  shareRuns += 1;
                  const attempt = shareRuns;
                  let resumeBody = (): void => {};
                  // A body whose callers all left before its first line ran is not clean: it was
                  // already without a caller while it ran. Nor is one that starts while an evict
                  // has not returned: it may belong to the incarnation that evict ends.
                  const share: Share = {
                    run: attempt,
                    resume: () => resumeBody(),
                    opened: false,
                    ended: false,
                    clean:
                      pendingOf(sharers).length > 0 &&
                      evicts.every((evict) => evict.pollUnsafe() !== undefined),
                  };
                  shares.push(share);
                  // An interrupted body is marked ended, so the model changes callers over and
                  // resumes only a body that still runs.
                  yield* Effect.ensuring(
                    Effect.callback<void>((resume) => {
                      resumeBody = () => resume(Effect.void);
                    }),
                    Effect.sync(() => {
                      share.ended = true;
                    })
                  );
                  return attempt;
                },
                { admission: "join", timeout: "unbounded" }
              ),
            },
          }
        ) {}
        const runtime = yield* Testing.start({ closeTimeout: closeLimit });
        // The tokens every `stage` call that landed staged, across the incarnations.
        const tokens = Box.make<ReadonlyArray<number>>(runtime.realm, []);
        const recording = yield* Effect.forkChild(Stream.runCollect(runtime.events), {
          startImmediately: true,
        });
        const session = runtime.handle(Session);
        const callers: Array<Fiber.Fiber<unknown>> = [];
        const readers: Array<Fiber.Fiber<unknown>> = [];
        const stagers = new Map<number, Fiber.Fiber<Exit.Exit<void, unknown>>>();
        // The tokens whose caller left after they landed, its answer still on its way.
        const leftLate = new Set<number>();
        const sharers: Array<Fiber.Fiber<Exit.Exit<number, unknown>>> = [];
        // The evicts the model forked, so a `share` body knows whether one has not returned.
        const evicts: Array<Fiber.Fiber<void>> = [];
        // The callers the model made leave: an interrupted fiber may not have ended by the time
        // the model next counts who is pending, and a caller that left is not waiting.
        const leftCallers = new Set<Fiber.Fiber<unknown>>();
        const pendingOf = <A>(fibers: ReadonlyArray<Fiber.Fiber<A>>): Array<Fiber.Fiber<A>> =>
          fibers.filter((fiber) => fiber.pollUnsafe() === undefined && !leftCallers.has(fiber));
        // After any of these, the callers still pending need not wait on the running body.
        const dirty = (): void => {
          for (const share of shares) {
            if (!share.ended) {
              share.clean = false;
            }
          }
        };
        const dirtyIfNoSharer = (): void => {
          if (pendingOf(sharers).length === 0) {
            dirty();
          }
        };
        const leave = (fiber: Fiber.Fiber<unknown>): void => {
          leftCallers.add(fiber);
          fiber.interruptUnsafe();
          dirtyIfNoSharer();
        };
        // Each `share` burst: the run of the clean body it began on, and its callers that were
        // pending at any moment of it.
        const bursts: Array<{
          readonly run: number;
          readonly callers: ReadonlyArray<Fiber.Fiber<Exit.Exit<number, unknown>>>;
        }> = [];
        const callShare = Effect.gen(function* () {
          const sharer = yield* Effect.forkChild(Effect.exit(session.operations.share()), {
            startImmediately: true,
          });
          sharers.push(sharer);
          callers.push(sharer);
          return sharer;
        });
        const hungIn = (incarnation: number): boolean =>
          holds.some((hold) => hold.incarnation === incarnation && !hold.opened);
        const hung = (): Set<number> =>
          new Set(holds.flatMap((hold) => (hold.opened ? [] : [hold.incarnation])));

        // The incarnations whose close gave up, from the collected events.
        const gaveUp = new Set<number>();
        let scanned = 0;
        const scanEvents = (): void => {
          for (const event of runtime.collected.slice(scanned)) {
            const closing = "incarnation" in event ? countedOf(event) : undefined;
            if (event._tag === "CloseEnded" && event.end === "Defect" && closing !== undefined) {
              gaveUp.add(closing);
            }
            if (
              event._tag === "CloseStarted" &&
              [...gaveUp].some((earlier) => earlier !== closing && hungIn(earlier))
            ) {
              reached.closesBehindHung += 1;
            }
          }
          scanned = runtime.collected.length;
        };
        // At most one incarnation's live body runs at a time; the first overlap breaks the run.
        let overlapped = false;
        const checkLive = (): void => {
          if (!overlapped && running.size > 1) {
            overlapped = true;
            breaks(6, `the live bodies of incarnations [${[...running]}] run at once`);
          }
        };
        // A close's overrun is reported as it gives up, which only a clock step can make it do,
        // so each new report is judged against the cleanups hung as the clock last moved.
        let judged = 0;
        let hungAtClock = new Set<number>();
        const judgeReports = (): void => {
          for (const report of runtime.reported.slice(judged)) {
            if (report.work.kind !== "close") {
              continue;
            }
            reached.giveUps += 1;
            const incarnation = report.node ? countedOf(report.node) : undefined;
            if (incarnation !== undefined && livened.has(incarnation)) {
              reached.giveUpsWithLive += 1;
            }
            if (incarnation === undefined || !hungAtClock.has(incarnation)) {
              breaks(
                2,
                `incarnation ${incarnation} overran its close, though only [${[...hungAtClock]}] had a cleanup hung`
              );
            }
          }
          judged = runtime.reported.length;
        };
        // A caller answered with success has its token landed, and a token lands only once its
        // stage's section ended; the first token that breaks either breaks the run. No caller here leaves
        // from a watcher its own call's landing runs: that one is answered as left, its token
        // kept.
        let misLanded = false;
        const checkTokens = (): void => {
          const landed = Realm.untracked(runtime.realm, (read) => read(tokens));
          for (const [token, stager] of stagers) {
            const answer = stager.pollUnsafe();
            if (misLanded || answer === undefined || leftLate.has(token)) {
              continue;
            }
            // A caller that left ends interrupted itself, with no answer of the call's.
            const succeeded = Exit.isSuccess(answer) && Exit.isSuccess(answer.value);
            if (succeeded && !landed.includes(token)) {
              misLanded = true;
              breaks(
                7,
                `the caller of token ${token} was answered with success, but the token did not land; landed: [${landed}]`
              );
            } else if (landed.includes(token) && !sectionsEnded.has(token)) {
              misLanded = true;
              breaks(
                7,
                `token ${token} landed, though its stage's section never ended; landed: [${landed}]`
              );
            }
          }
        };
        // The callers of one burst that were answered with success waited on the body it began on.
        const checkBursts = (): void => {
          for (const [index, burst] of bursts.entries()) {
            const answered = burst.callers.flatMap((sharer) => {
              const answer = sharer.pollUnsafe();
              return answer !== undefined && Exit.isSuccess(answer) && Exit.isSuccess(answer.value)
                ? [answer.value.value]
                : [];
            });
            if (answered.some((run) => run !== burst.run)) {
              breaks(
                8,
                `share burst ${index + 1} began on run ${burst.run}, but its callers answered with success got runs [${answered}]`
              );
              return;
            }
          }
        };
        const passLimit = Effect.gen(function* () {
          judgeReports();
          hungAtClock = hung();
          yield* TestClock.adjust(closeLimit);
          yield* turns(20);
          judgeReports();
          scanEvents();
          checkLive();
        });

        const pick = (): HostEvent => {
          let roll = next() * totalWeight;
          for (const event of hostEvents) {
            roll -= weights[event];
            if (roll < 0) {
              return event;
            }
          }
          return "turns";
        };
        for (let count = 0; count < stepCount; count += 1) {
          switch (pick()) {
            case "hold":
              callers.push(
                yield* Effect.forkChild(Effect.exit(session.operations.hold()), {
                  startImmediately: true,
                })
              );
              break;
            case "ping":
              callers.push(
                yield* Effect.forkChild(Effect.exit(session.operations.ping()), {
                  startImmediately: true,
                })
              );
              break;
            case "stage": {
              const token = stagers.size + 1;
              const stager = yield* Effect.forkChild(Effect.exit(session.operations.stage(token)), {
                startImmediately: true,
              });
              stagers.set(token, stager);
              callers.push(stager);
              break;
            }
            case "leave": {
              const pending = pendingOf(callers);
              const leaving = pending[Math.floor(next() * pending.length)];
              const landed = Realm.untracked(runtime.realm, (read) => read(tokens));
              for (const [token, stager] of stagers) {
                if (stager === leaving && landed.includes(token)) {
                  leftLate.add(token);
                }
              }
              if (leaving !== undefined) {
                leave(leaving);
              }
              break;
            }
            case "evict":
              dirty();
              evicts.push(yield* Effect.forkChild(session.evict, { startImmediately: true }));
              break;
            case "read":
              readers.push(
                yield* Effect.forkChild(Effect.exit(session.read), { startImmediately: true })
              );
              break;
            case "clock":
              yield* passLimit;
              break;
            case "open": {
              const oldest = holds.find((hold) => !hold.opened);
              if (oldest !== undefined) {
                oldest.opened = true;
                yield* Deferred.succeed(oldest.gate, undefined);
              }
              break;
            }
            case "finish": {
              // The latest `share` body still running is resumed, whether or not a `stage` body
              // waits: a node runs one call at a time, so the two rarely wait together.
              const sharing = shares.findLast((share) => !share.opened && !share.ended);
              if (sharing !== undefined) {
                sharing.opened = true;
                sharing.clean = false;
                sharing.resume();
              }
              // The latest `stage` body still waiting is resumed alone, or with its caller leaving
              // just before or just after, with no turn between.
              const running = stages.findLast((stage) => !stage.opened);
              if (running === undefined) {
                break;
              }
              const stager = stagers.get(running.token);
              const how = Math.floor(next() * 3);
              const leaving = how > 0 && stager !== undefined && stager.pollUnsafe() === undefined;
              if (leaving) {
                reached.leavesAtFinish += 1;
              }
              if (leaving && how === 1) {
                stager.interruptUnsafe();
              }
              running.opened = true;
              running.resume();
              if (leaving && how === 2) {
                stager.interruptUnsafe();
              }
              break;
            }
            case "share":
              yield* callShare;
              break;
            case "overlap": {
              // Callers change over with no turn between, and some `share` caller always waits, so
              // the burst itself never leaves the body it began on without a caller.
              const began = shares.findLast(
                (share) => !share.opened && !share.ended && share.clean
              );
              if (began === undefined || pendingOf(sharers).length === 0) {
                break;
              }
              const burst = new Set(pendingOf(sharers));
              const waiting = [...burst];
              const arrived = new Set<Fiber.Fiber<unknown>>();
              let arrivedLeft = false;
              const actions = 3 + Math.floor(next() * 3);
              for (let action = 0; action < actions; action += 1) {
                const pending = pendingOf(sharers);
                if (pending.length <= 1 || next() < 0.5) {
                  const sharer = yield* callShare;
                  burst.add(sharer);
                  arrived.add(sharer);
                } else {
                  const leaving = pending[Math.floor(next() * pending.length)];
                  if (leaving !== undefined) {
                    arrivedLeft ||= arrived.has(leaving);
                    leave(leaving);
                  }
                }
              }
              // The shape a call that restarts its body breaks: the callers it began with all
              // left, and an arrival left while another still waits.
              const stillPending = new Set<Fiber.Fiber<unknown>>(pendingOf(sharers));
              if (
                waiting.every((caller) => !stillPending.has(caller)) &&
                arrivedLeft &&
                [...arrived].some((caller) => stillPending.has(caller))
              ) {
                reached.changeovers += 1;
              }
              bursts.push({ run: began.run, callers: [...burst] });
              break;
            }
            case "turns":
              yield* turns(Math.floor(next() * 21));
              break;
          }
          scanEvents();
          checkLive();
          checkTokens();
          dirtyIfNoSharer();
        }

        // The stop: turns, then the clock past the limit, until it returns, within the bound.
        dirty();
        const stopping = yield* Effect.forkChild(Effect.exit(runtime.stop), {
          startImmediately: true,
        });
        for (let round = 0; ; round += 1) {
          yield* turns(20);
          scanEvents();
          checkLive();
          if (stopping.pollUnsafe() !== undefined) {
            break;
          }
          if (round === stopRounds) {
            breaks(5, `the stop had not returned after ${stopRounds} rounds`);
            break;
          }
          yield* passLimit;
        }
        judgeReports();
        if (hung().size > 0) {
          reached.stopsWithHung += 1;
        }
        const unanswered = [...callers, ...readers].filter(
          (fiber) => fiber.pollUnsafe() === undefined
        ).length;
        if (unanswered > 0) {
          breaks(5, `${unanswered} callers or readers unanswered once the stop returned`);
        }
        for (let incarnation = 1; incarnation <= incarnations; incarnation += 1) {
          if (!hungIn(incarnation) && !released.includes(incarnation)) {
            breaks(
              3,
              `incarnation ${incarnation} has no cleanup hung but its scope was not released by the stop; hung: [${[...hung()]}]`
            );
          }
        }
        // The stream completes with the stop, before any hung cleanup finishes.
        yield* turns(20);
        const recorded = recording.pollUnsafe();
        if (recorded === undefined || Exit.isFailure(recorded)) {
          breaks(1, "the event stream had not completed once the stop returned");
        } else {
          checkPairs(recorded.value, (detail) => breaks(1, detail));
        }

        for (const hold of holds) {
          if (!hold.opened) {
            hold.opened = true;
            yield* Deferred.succeed(hold.gate, undefined);
          }
        }
        for (const stage of stages) {
          if (!stage.opened) {
            stage.opened = true;
            stage.resume();
          }
        }
        for (const share of shares) {
          if (!share.opened) {
            share.opened = true;
            share.clean = false;
            share.resume();
          }
        }
        yield* turns(200);
        checkTokens();
        checkBursts();
        for (let incarnation = 1; incarnation <= incarnations; incarnation += 1) {
          const times = released.filter((each) => each === incarnation).length;
          if (times !== 1) {
            breaks(4, `incarnation ${incarnation}'s scope was released ${times} times`);
          }
        }
        if (recorded === undefined) {
          yield* Fiber.interrupt(recording);
        }
        return broken;
      }),
      TestClock.layer()
    )
  );

/** Checks the stream's seq and pairs each call's and each live run's start with its one end. */
const checkPairs = (
  events: ReadonlyArray<Frond.RuntimeEvent>,
  breaks: (detail: string) => void
): void => {
  const gaps = events.filter((event, at) => event.seq !== at + 1).length;
  if (gaps > 0) {
    breaks(`${gaps} events out of seq`);
    return;
  }
  const open = new Map<string, number>();
  for (const event of events) {
    let work: string;
    let starts: boolean;
    if (event._tag === "CallStarted" || event._tag === "CallEnded") {
      work = `call ${event.call} of incarnation ${placeOf(event)} as job ${event.job}`;
      starts = event._tag === "CallStarted";
    } else if (event._tag === "LiveStarted" || event._tag === "LiveEnded") {
      work = `live run ${event.run} of incarnation ${placeOf(event)}`;
      starts = event._tag === "LiveStarted";
    } else {
      continue;
    }
    if (starts) {
      open.set(work, (open.get(work) ?? 0) + 1);
    } else if ((open.get(work) ?? 0) === 0) {
      breaks(`${work} ended without a start, or ended twice`);
    } else {
      open.set(work, (open.get(work) ?? 0) - 1);
    }
  }
  for (const [work, count] of open) {
    if (count !== 0) {
      breaks(`${work} started and never ended`);
    }
  }
};

describe("the host model", () => {
  for (let seed = 1; seed <= seedCount; seed += 1) {
    test(`seed ${seed}`, async () => {
      expect(await runSeed(seed)).toEqual([]);
    });
  }

  test("the seeds reach a close that gives up, a later close behind it, a stop with a cleanup hung, a give-up on an incarnation with a live body, a caller leaving as its body is let finish, and a share burst whose first callers all left, with an arrival gone and an arrival still waiting", () => {
    expect({
      giveUps: reached.giveUps > 0,
      closesBehindHung: reached.closesBehindHung > 0,
      stopsWithHung: reached.stopsWithHung > 0,
      giveUpsWithLive: reached.giveUpsWithLive > 0,
      leavesAtFinish: reached.leavesAtFinish > 0,
      changeovers: reached.changeovers > 0,
    }).toEqual({
      giveUps: true,
      closesBehindHung: true,
      stopsWithHung: true,
      giveUpsWithLive: true,
      leavesAtFinish: true,
      changeovers: true,
    });
  });
});
