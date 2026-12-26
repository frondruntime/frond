// The runs behind the pages' demos. Each one runs the samples' own classes on a test runtime under
// Effect's test clock and answers what the runtime emitted: its events as they are, and where a
// demo shows one, a caller's answer or a failure report. `demoRuns.test.ts` compares each answer
// with the fixture the islands import from `fixtures/`, so a demo's log lines are a real run's.
// No page imports this file.
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import { Box, Realm } from "@frondruntime/sorus";
import { Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { fetchProfile, fetchRoom, memoryNames, Names } from "./clients";
import { Chat, Directory, Room, SignOut, Ticker, Transport, watchCrowd } from "./sections";

/** How a call or a read answered its caller. */
export interface Answer {
  readonly _tag: "Success" | "Failed" | "Defect" | "Interrupted";
  /** Why, for an interrupted one. */
  readonly reason?: string;
}

/** Lets the forked fibers and the runtime's sinks run for a while. */
const turns = Effect.gen(function* () {
  for (let index = 0; index < 50; index += 1) {
    yield* Effect.yieldNow;
  }
});

/** Moves the clock past every client's delay, and lets what that woke run. */
const pass = Effect.gen(function* () {
  yield* turns;
  yield* TestClock.adjust("2 seconds");
  yield* turns;
});

const answerOf = <A>(exit: Exit.Exit<A, Frond.ReadError>): Answer => {
  if (Exit.isSuccess(exit)) {
    return { _tag: "Success" };
  }
  const error = exit.cause.reasons[0];
  if (error?._tag !== "Fail") {
    return { _tag: "Defect" };
  }
  return error.error._tag === "Interrupted"
    ? { _tag: "Interrupted", reason: error.error.reason }
    : { _tag: error.error._tag };
};

/** Runs `effect` to its end while the clock moves, and answers how it ended. */
const settle = <A>(effect: Effect.Effect<A, Frond.ReadError>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.exit(effect));
    yield* pass;
    return yield* Fiber.join(fiber);
  });

/** The events the runtime emitted from `from` on. */
const since = (runtime: TestRuntime, from: number): ReadonlyArray<Frond.RuntimeEvent> =>
  runtime.collected.slice(from);

// Each run keeps its own name store, signed in as ann, so a sign-out in one leaves the next alone.
const onTestClock = <A>(run: Effect.Effect<A>): Promise<A> =>
  Effect.runPromise(
    run.pipe(Effect.provideService(Names, memoryNames("ann")), Effect.provide(TestClock.layer()))
  );

/** Sign-out: the directory is read, then the workflow clears the name and evicts the session. */
export const signOutRun = () =>
  onTestClock(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      yield* settle(runtime.handle(Directory).read);
      const from = runtime.collected.length;
      yield* settle(runtime.workflow(SignOut));
      yield* pass;
      const events = since(runtime, from);
      yield* runtime.stop;
      return { events };
    })
  );

/** The lowest and highest count the derived value demo's counter reaches. */
const counterFloor = 95;
const counterCeiling = 106;

// One count at a time from the floor up to the ceiling and back down: every write the counter can
// make, up or down.
const counterWrites = [
  ...Array.from({ length: counterCeiling - counterFloor }, (_, index) => counterFloor + index + 1),
  ...Array.from(
    { length: counterCeiling - counterFloor },
    (_, index) => counterCeiling - index - 1
  ),
];

/**
 * The derived value: the sample's `watchCrowd` over a viewer box at the counter's floor, then every
 * one-count write the counter can make, up to its ceiling and back down. A step is the count before
 * and after, `busy` after it, and what the sample's watch said, if it ran. The watch's only effect
 * is a `console.info` line, so the run hears it there and puts it back.
 */
export const derivedRun = (): Promise<unknown> => {
  const said: Array<string> = [];
  const info = console.info;
  console.info = (line: string) => {
    said.push(line);
  };
  try {
    const realm = Realm.make();
    const $viewers = Box.make(realm, counterFloor);
    const { $busy, stop } = watchCrowd(realm, $viewers);
    const steps = counterWrites.map((count) => {
      said.length = 0;
      const from = Realm.untracked(realm, (read) => read($viewers));
      Realm.update(realm, (_read, write) => write($viewers, count));
      return {
        from,
        viewers: count,
        busy: Realm.untracked(realm, (read) => read($busy)),
        watch: said[0] ?? null,
      };
    });
    stop();
    Realm.dispose(realm);
    return Promise.resolve({ floor: counterFloor, ceiling: counterCeiling, steps });
  } finally {
    console.info = info;
  }
};

const symbols = ["ACME", "GLOBEX", "INITECH"] as const;

/** How often a live ticker polls: the sample's one-second spacing after each 100 ms answer. */
const pollMillis = 1100;

// About one full swing of the stand-in price, so a replay that loops them does not jump.
const pollsSampled = 11;

/** The live ticker: three tickers are read, the second is evicted, then read again. */
export const tickerRun = () =>
  onTestClock(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      for (const symbol of symbols) {
        yield* settle(runtime.handle(Ticker, { symbol }).read);
      }
      const opened = runtime.collected.length;
      const second = runtime.handle(Ticker, { symbol: symbols[1] });
      yield* settle(second.evict);
      yield* pass;
      const evicted = runtime.collected.length;
      yield* settle(second.read);
      const events = since(runtime, 0);
      // Every ticker is live again: each poll writes its price box, read here once per poll.
      const boxes = yield* Effect.orDie(
        Effect.forEach(symbols, (symbol) =>
          Effect.map(
            runtime.handle(Ticker, { symbol }).read,
            (instance) => [symbol, instance.result.$price] as const
          )
        )
      );
      const prices: Array<Readonly<Record<string, number>>> = [];
      for (let poll = 0; poll < pollsSampled; poll += 1) {
        yield* TestClock.adjust(`${pollMillis} millis`);
        yield* turns;
        prices.push(
          Object.fromEntries(
            boxes.map(([symbol, box]) => [
              symbol,
              Realm.untracked(runtime.realm, (read) => read(box)),
            ])
          )
        );
      }
      yield* runtime.stop;
      return {
        open: events.slice(0, opened),
        evict: events.slice(opened, evicted),
        read: events.slice(evicted),
        pollMillis,
        prices,
      };
    })
  );

const admissions = ["queue", "reject", "join", "latest"] as const;

// The sample's `Room` declares `join` with the admission `join`. The other three runs use this
// copy of it, which differs in the admission alone.
const roomAdmitting = (admission: Frond.Admission) =>
  class extends Frond.Node(
    {
      name: "Room",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ title: string; $joined: Box<boolean>; $viewers: Box<number> }>(),
      dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
    },
    {
      acquire: Frond.Acquire(
        function* (context) {
          const room = yield* context.dependencies.transport.result.room;
          return {
            title: room.title,
            $joined: Box.make(context.realm, false),
            $viewers: Box.make(context.realm, 0),
          };
        },
        { timeout: "5 seconds" }
      ),
      operations: {
        join: Frond.Operation(
          function* (context) {
            const { viewers } = yield* context.dependencies.transport.result.join;
            yield* Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (_read, write) => {
                write(context.result.$joined, true);
                write(context.result.$viewers, viewers);
              })
            );
          },
          { timeout: "5 seconds", admission }
        ),
      },
    }
  ) {};

/** The double tap: `join` is called twice at once, under each admission. */
export const admissionRuns = () =>
  onTestClock(
    Effect.gen(function* () {
      const runs: Array<{
        readonly admission: Frond.Admission;
        readonly events: ReadonlyArray<Frond.RuntimeEvent>;
        readonly first: Answer;
        readonly second: Answer;
      }> = [];
      for (const admission of admissions) {
        const runtime = yield* Testing.start();
        const room = runtime.handle(admission === "join" ? Room : roomAdmitting(admission));
        yield* settle(room.read);
        const from = runtime.collected.length;
        const first = yield* Effect.forkChild(Effect.exit(room.operations.join()));
        yield* turns;
        const second = yield* Effect.forkChild(Effect.exit(room.operations.join()));
        yield* pass;
        yield* pass;
        runs.push({
          admission,
          events: since(runtime, from),
          first: answerOf(yield* Fiber.join(first)),
          second: answerOf(yield* Fiber.join(second)),
        });
        yield* runtime.stop;
      }
      return runs;
    })
  );

// A report without what differs from run to run or names the machine it ran on: its id, the
// runtime's id, the trace, the time, and each cause's stack frames.
const withoutRunDetail = (report: Frond.Report) => ({
  code: report.code,
  outcome: report.outcome,
  recovery: report.recovery,
  report: report.report,
  node: report.node,
  work: report.work,
  workflow: report.workflow,
  cause: report.cause.map((entry) => ({
    name: entry.name,
    fields: entry.fields,
    message: entry.message,
  })),
  truncated: report.truncated,
  fingerprint: report.fingerprint,
});

/** A chat session: the room is joined, one message is sent, and the next fails. */
export const chatRun = () =>
  onTestClock(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const chat = runtime.handle(Chat);
      yield* settle(chat.read);
      yield* settle(runtime.handle(Room).operations.join());
      yield* settle(chat.operations.send("hello"));
      const refused = answerOf(yield* settle(chat.operations.send("")));
      yield* pass;
      const events = since(runtime, 0);
      const reports = runtime.reported.map(withoutRunDetail);
      yield* runtime.stop;
      return { events, refused, reports };
    })
  );

// Three of the samples' node names, declared so their reads close a loop: chat reads presence,
// presence reads room, and room reads chat. The types refuse a cycle too, since each class's type would need
// the next one's, so the read that closes the loop is declared through the erased node type.
class LoopRoom extends Frond.Node(
  {
    name: "Room",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ readonly title: string }>(),
    dependencies: Frond.Dependencies(
      (): {
        readonly chat: Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown>>;
      } => ({
        chat: Frond.Dependency.on(LoopChat as Frond.NodeClass<unknown, unknown, unknown>),
      })
    ),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* fetchRoom;
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

class LoopPresence extends Frond.Node(
  {
    name: "Presence",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({ room: Frond.Dependency.on(LoopRoom) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed(context.dependencies.room.result.title);
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

class LoopChat extends Frond.Node(
  {
    name: "Chat",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({ presence: Frond.Dependency.on(LoopPresence) })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* Effect.succeed(context.dependencies.presence.result);
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

/** The cycle: reading the chat of a graph whose dependencies close a loop. */
export const cycleRun = () =>
  onTestClock(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const exit = yield* settle(runtime.handle(LoopChat).read);
      const events = since(runtime, 0);
      yield* runtime.stop;
      const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
      const fault = error?._tag === "Fail" ? error.error : undefined;
      const defect = fault?._tag === "Defect" ? fault.defect : undefined;
      return {
        events,
        answer: answerOf(exit),
        defect:
          defect instanceof Frond.DependencyCycle
            ? { _tag: defect._tag, message: defect.message }
            : undefined,
      };
    })
  );

class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.structure<{ readonly userId: string }>(),
    result: Frond.Result.type<{ readonly name: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        return yield* fetchProfile(context.key.userId);
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

/** The late result: a profile is evicted while its acquire is still in flight. */
export const lateResultRun = () =>
  onTestClock(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const profile = runtime.handle(Profile, { userId: "ann" });
      const reader = yield* Effect.forkChild(Effect.exit(profile.read));
      yield* turns;
      const stateTag = () => Realm.untracked(runtime.realm, (read) => read(profile.state)._tag);
      const before = stateTag();
      yield* profile.evict;
      yield* pass;
      const read = answerOf(yield* Fiber.join(reader));
      const events = since(runtime, 0);
      const after = stateTag();
      yield* runtime.stop;
      return { events, read, before, after };
    })
  );
