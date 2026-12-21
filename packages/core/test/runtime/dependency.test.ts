import { describe, expect, test } from "bun:test";
import { Realm } from "@frondruntime/sorus-effect";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { DependencyCycle, DependencyFailed } from "../../src/dependency";
import { Frond } from "../../src/index";
import { Testing } from "../../src/testing";
import { readyResult } from "../readyResult";
import { errorOf, host, open, release, run, turns } from "./runtimeTestFixtures";

const stateOf = <A, Ops>(
  realm: Realm,
  handle: Frond.Handle<A, unknown, Ops>
): Frond.State<unknown> => readyResult(Realm.untracked(realm, (read) => read(handle.state)));

/** A finalizer that takes turns before it records `name`, so a close that does not wait loses. */
const slowRelease = (closed: Array<string>, name: string) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      for (let turn = 0; turn < 5; turn += 1) {
        yield* Effect.yieldNow;
      }
      closed.push(name);
    })
  );

const record = (closed: Array<string>, name: string) =>
  Effect.addFinalizer(() => Effect.sync(() => closed.push(name)));

/** A node any class can depend on, typed as the dependency views of a cycle must be. */
type AnyNode = Frond.NodeClass<unknown, unknown, unknown>;

describe("a dependency", () => {
  test("a dependent reads its result and calls its operations, in its acquire and its operations", async () => {
    const { runtime, failures } = host();
    const sent: Array<string> = [];
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ url: string }>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed({ url: "ws://desk" });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* (ctx, message: string) {
              sent.push(message);
              return yield* Effect.succeed(`${ctx.result.url} ${message}`);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ url: string; greeting: string }>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            const greeting = yield* ctx.dependencies.transport.operations.send("hello");
            return { url: ctx.dependencies.transport.result.url, greeting };
          },
          { timeout: "unbounded" }
        ),
        operations: {
          ping: Frond.Operation(
            function* (ctx) {
              return yield* ctx.dependencies.transport.operations.send(`ping ${ctx.result.url}`);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const session = runtime.handle(Session);

    expect((await run(session.read)).result).toEqual({
      url: "ws://desk",
      greeting: "ws://desk hello",
    });
    expect(await run(session.operations.ping())).toBe("ws://desk ping ws://desk");
    expect(sent).toEqual(["hello", "ping ws://desk"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("every dependency is Ready before the dependent's acquire body runs, and they acquire together", async () => {
    const { realm, runtime, failures } = host();
    const transportGate = open();
    const storageGate = open();
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(transportGate);
            return "transport";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Storage extends Frond.Node(
      {
        name: "Storage",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Deferred.await(storageGate);
            return "storage";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const seen: Array<ReadonlyArray<string>> = [];
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({
          transport: Frond.Dependency.on(Transport),
          storage: Frond.Dependency.on(Storage),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            seen.push([
              stateOf(realm, runtime.handle(Transport))._tag,
              stateOf(realm, runtime.handle(Storage))._tag,
            ]);
            return yield* Effect.succeed(
              `${ctx.dependencies.transport.result}+${ctx.dependencies.storage.result}`
            );
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const reader = Effect.runFork(runtime.handle(Session).read);
    await run(turns);
    expect(stateOf(realm, runtime.handle(Transport))._tag).toBe("Pending");
    expect(stateOf(realm, runtime.handle(Storage))._tag).toBe("Pending");
    expect(seen).toEqual([]);

    release(storageGate);
    await run(turns);
    expect(seen).toEqual([]);
    release(transportGate);
    expect((await run(Fiber.join(reader))).result).toBe("transport+storage");
    expect(seen).toEqual([["Ready", "Ready"]]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an evict of the dependency evicts its dependent, whose scope closes first", async () => {
    const { realm, runtime, failures } = host();
    const closed: Array<string> = [];
    let acquires = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            yield* record(closed, `Transport ${acquires}`);
            return acquires;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            yield* slowRelease(closed, `Session over ${ctx.dependencies.transport.result}`);
            return ctx.dependencies.transport.result;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const transport = runtime.handle(Transport);
    const session = runtime.handle(Session);
    expect((await run(session.read)).result).toBe(1);

    await run(transport.evict);
    await run(turns);
    expect(closed).toEqual(["Session over 1", "Transport 1"]);
    expect(stateOf(realm, session)).toEqual({ _tag: "Idle" });
    expect((await run(session.read)).result).toBe(2);
    await run(runtime.stop);
    expect(closed).toEqual(["Session over 1", "Transport 1", "Session over 2", "Transport 2"]);
    expect(failures).toEqual([]);
  });

  test("an evict of the dependent leaves its dependency Ready", async () => {
    const { realm, runtime, failures } = host();
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("transport");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const session = runtime.handle(Session);
    expect((await run(session.read)).result).toBe("transport");
    await run(session.evict);
    await run(turns);
    expect(stateOf(realm, session)).toEqual({ _tag: "Idle" });
    expect(stateOf(realm, runtime.handle(Transport))).toEqual({
      _tag: "Ready",
      value: "transport",
    });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  const stopOrder = async (dependencyFirst: boolean): Promise<ReadonlyArray<string>> => {
    const { runtime, failures } = host();
    const closed: Array<string> = [];
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* record(closed, "Transport");
            return "transport";
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            yield* slowRelease(closed, "Session");
            return ctx.dependencies.transport.result;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    if (dependencyFirst) {
      expect((await run(runtime.handle(Transport).read)).result).toBe("transport");
    }
    expect((await run(runtime.handle(Session).read)).result).toBe("transport");
    await run(runtime.stop);
    expect(failures).toEqual([]);
    return closed;
  };

  test("stop closes a dependent before its dependency when the dependency's handle came first", async () => {
    expect(await stopOrder(true)).toEqual(["Session", "Transport"]);
  });

  test("stop closes a dependent before the dependency its acquire made", async () => {
    expect(await stopOrder(false)).toEqual(["Session", "Transport"]);
  });

  test("a failed dependency fails its dependent with DependencyFailed, and its evict clears it", async () => {
    const { realm, runtime, failures } = host();
    let attempts = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              return yield* Effect.fail("offline" as const);
            }
            return attempts;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let bodies = 0;
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            bodies += 1;
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const session = runtime.handle(Session);

    const error = await errorOf(session.read);
    expect(error).toEqual({
      _tag: "Failed",
      failure: new DependencyFailed({ dependency: "Transport", failure: "offline" }),
    });
    expect(error._tag === "Failed" && error.failure instanceof DependencyFailed).toBe(true);
    expect(bodies).toBe(0);

    await run(runtime.handle(Transport).evict);
    await run(turns);
    expect(stateOf(realm, session)).toEqual({ _tag: "Idle" });
    expect((await run(session.read)).result).toBe(2);
    expect(bodies).toBe(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry of a dependent that failed with DependencyFailed restarts the deepest failed dependency, and the chain recovers", async () => {
    const { realm, runtime, failures } = host();
    const attempts: Array<string> = [];
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts.push("Transport");
            if (attempts.length === 1) {
              return yield* Effect.fail("offline" as const);
            }
            return yield* Effect.succeed("ws://desk");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            attempts.push("Session");
            return yield* Effect.succeed(`session over ${ctx.dependencies.transport.result}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Inbox extends Frond.Node(
      {
        name: "Inbox",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ session: Frond.Dependency.on(Session) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            attempts.push("Inbox");
            return yield* Effect.succeed(`inbox of ${ctx.dependencies.session.result}`);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const transport = runtime.handle(Transport);
    const session = runtime.handle(Session);
    const inbox = runtime.handle(Inbox);

    expect(await errorOf(inbox.read)).toEqual({
      _tag: "Failed",
      failure: new DependencyFailed({
        dependency: "Session",
        failure: new DependencyFailed({ dependency: "Transport", failure: "offline" }),
      }),
    });
    await run(turns);
    expect(stateOf(realm, session)._tag).toBe("Failed");

    await run(inbox.retry);
    // The retry restarted the transport, whose cascade returned its failed dependents to Idle.
    expect(stateOf(realm, transport)._tag).not.toBe("Failed");
    expect(stateOf(realm, session)).toEqual({ _tag: "Idle" });
    expect(stateOf(realm, inbox)).toEqual({ _tag: "Idle" });
    expect((await run(inbox.read)).result).toBe("inbox of session over ws://desk");
    expect(attempts).toEqual(["Transport", "Transport", "Session", "Inbox"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry restarts every failed dependency of the dependent at once", async () => {
    const { runtime, failures } = host();
    const attempts: Array<string> = [];
    const failingOnce = (name: string) =>
      class extends Frond.Node(
        {
          name,
          key: Frond.Key.singleton(),
          result: Frond.Result.type<string>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              attempts.push(name);
              if (attempts.filter((each) => each === name).length === 1) {
                return yield* Effect.fail(`${name} down` as const);
              }
              return yield* Effect.succeed(name);
            },
            { timeout: "unbounded" }
          ),
        }
      ) {};
    const Transport = failingOnce("Transport");
    const Clock = failingOnce("Clock");
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({
          transport: Frond.Dependency.on(Transport),
          clock: Frond.Dependency.on(Clock),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            attempts.push("Session");
            return yield* Effect.succeed(
              `${ctx.dependencies.transport.result} ${ctx.dependencies.clock.result}`
            );
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const session = runtime.handle(Session);
    expect((await errorOf(session.read))._tag).toBe("Failed");
    await run(turns);

    await run(session.retry);
    expect((await run(session.read)).result).toBe("Transport Clock");
    expect(attempts.filter((each) => each === "Transport")).toHaveLength(2);
    expect(attempts.filter((each) => each === "Clock")).toHaveLength(2);
    expect(attempts.filter((each) => each === "Session")).toHaveLength(1);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry of a dependent whose own acquire failed restarts it and leaves its dependency Ready", async () => {
    const { realm, runtime, failures } = host();
    const attempts: Array<string> = [];
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts.push("Transport");
            return yield* Effect.succeed("ws://desk");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            attempts.push("Session");
            if (attempts.filter((each) => each === "Session").length === 1) {
              return yield* Effect.fail("refused" as const);
            }
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const session = runtime.handle(Session);
    expect(await errorOf(session.read)).toEqual({ _tag: "Failed", failure: "refused" });
    await run(turns);

    await run(session.retry);
    expect((await run(session.read)).result).toBe("ws://desk");
    expect(stateOf(realm, runtime.handle(Transport))).toEqual({
      _tag: "Ready",
      value: "ws://desk",
    });
    expect(attempts).toEqual(["Transport", "Session", "Session"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a retry through one dependent returns the failed dependency's other dependents to Idle", async () => {
    const { realm, runtime, failures } = host();
    let attempts = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            attempts += 1;
            if (attempts === 1) {
              return yield* Effect.fail("offline" as const);
            }
            return attempts;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Presence extends Frond.Node(
      {
        name: "Presence",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const session = runtime.handle(Session);
    const presence = runtime.handle(Presence);
    expect((await errorOf(session.read))._tag).toBe("Failed");
    expect((await errorOf(presence.read))._tag).toBe("Failed");
    await run(turns);

    await run(session.retry);
    expect(stateOf(realm, presence)).toEqual({ _tag: "Idle" });
    expect((await run(presence.read)).result).toBe(2);
    expect((await run(session.read)).result).toBe(2);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a dependency acquire that interrupts itself interrupts the dependent's", async () => {
    const { runtime, failures } = host();
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.interrupt;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    let bodies = 0;
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies += 1;
            return yield* Effect.succeed("session");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(await errorOf(runtime.handle(Session).read)).toEqual({
      _tag: "Interrupted",
      reason: "AcquireInterrupted",
    });
    expect(bodies).toBe(0);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a dependent acquire its reader left keeps its read of the dependency", async () => {
    const { realm, runtime, failures } = host();
    const closed: Array<string> = [];
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* record(closed, "Transport");
            return yield* Effect.never;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const reader = Effect.runFork(runtime.handle(Session).read);
    await run(turns);
    expect(stateOf(realm, runtime.handle(Transport))._tag).toBe("Pending");

    await run(Fiber.interrupt(reader));
    await run(turns);
    // The acquires are the nodes': the reader leaving ends neither.
    expect(closed).toEqual([]);
    expect(stateOf(realm, runtime.handle(Session))).toEqual({ _tag: "Pending" });
    expect(stateOf(realm, runtime.handle(Transport))).toEqual({ _tag: "Pending" });
    await run(runtime.stop);
    expect(closed).toEqual(["Transport"]);
    expect(failures).toEqual([]);
  });

  test("a call through the view of an ended incarnation answers Evicted at once, never queued", async () => {
    const { realm, runtime, failures } = host();
    const closeGate = open();
    let acquires = 0;
    class Transport extends Frond.Node(
      {
        name: "Transport",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            acquires += 1;
            yield* Effect.addFinalizer(() => Deferred.await(closeGate));
            return acquires;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          send: Frond.Operation(
            function* (ctx) {
              return yield* Effect.succeed(ctx.result);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const kept: Array<() => Effect.Effect<number, Frond.ReadError>> = [];
    class Session extends Frond.Node(
      {
        name: "Session",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            kept.push(ctx.dependencies.transport.operations.send);
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const transport = runtime.handle(Transport);
    expect((await run(runtime.handle(Session).read)).result).toBe(1);
    const [send] = kept;
    if (send === undefined) {
      throw new Error("the acquire kept no call");
    }
    expect(await run(send())).toBe(1);

    await run(transport.evict);
    await run(turns);
    // The dependency is Closing behind its gated finalizer, which projects `Idle`; the call does
    // not wait for it.
    expect(stateOf(realm, transport)).toEqual({ _tag: "Idle" });
    expect(await errorOf(send())).toEqual({
      _tag: "Interrupted",
      reason: "Evicted",
    });

    release(closeGate);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a cycle is a defect naming its path, and no body runs", async () => {
    const { runtime, failures } = host();
    const bodies: Array<string> = [];
    // A typed cycle cannot be written: each class's type would need the other's. The first
    // class's dependencies are read through the erased node type.
    class First extends Frond.Node(
      {
        name: "First",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(
          (): {
            readonly second: Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown>>;
          } => ({
            second: Frond.Dependency.on(Second as AnyNode),
          })
        ),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push("First");
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Second extends Frond.Node(
      {
        name: "Second",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ first: Frond.Dependency.on(First) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push("Second");
            return yield* Effect.succeed(2);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Third extends Frond.Node(
      {
        name: "Third",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({ first: Frond.Dependency.on(First) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push("Third");
            return yield* Effect.succeed(3);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}

    const cycle = new DependencyCycle({ path: ["First", "Second", "First"] });
    expect(cycle.message).toBe("First -> Second -> First");
    expect(await errorOf(runtime.handle(First).read)).toEqual({ _tag: "Defect", defect: cycle });
    expect(await errorOf(runtime.handle(Second).read)).toEqual({
      _tag: "Defect",
      defect: new DependencyCycle({ path: ["Second", "First", "Second"] }),
    });
    // A node off the cycle that depends on it dies with the cycle's own path.
    const third = await errorOf(runtime.handle(Third).read);
    expect(third).toEqual({ _tag: "Defect", defect: cycle });
    expect(third._tag === "Defect" && third.defect instanceof DependencyCycle).toBe(true);
    expect(bodies).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

/** A keyed dependency of any node, typed as the views of a node that names its own class must be. */
type AnyKeyed = Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown, unknown>>;

describe("a keyed dependency", () => {
  test("dependencies(key) reads the instance its key names, one per key", async () => {
    const { runtime, failures } = host();
    const shops: Array<string> = [];
    class Shop extends Frond.Node(
      {
        name: "Shop",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<{ title: string }>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            shops.push(ctx.key.id);
            return yield* Effect.succeed({ title: `shop ${ctx.key.id}` });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string; readonly page: number }>(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies((key) => ({
          shop: Frond.Dependency.on(Shop, { id: key.shopId }),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(
              `${ctx.dependencies.shop.result.title}, page ${ctx.key.page}`
            );
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Orders, { shopId: "a", page: 1 }).read)).result).toBe(
      "shop a, page 1"
    );
    expect((await run(runtime.handle(Orders, { shopId: "a", page: 2 }).read)).result).toBe(
      "shop a, page 2"
    );
    expect((await run(runtime.handle(Orders, { shopId: "b", page: 1 }).read)).result).toBe(
      "shop b, page 1"
    );
    // Both pages of shop a read the one instance its key names.
    expect(shops).toEqual(["a", "b"]);
    expect((await run(runtime.handle(Shop, { id: "a" }).read)).result).toEqual({ title: "shop a" });
    expect(shops).toEqual(["a", "b"]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("an evict of one key's dependency evicts only the dependents that read it", async () => {
    const { realm, runtime, failures } = host();
    class Shop extends Frond.Node(
      {
        name: "Shop",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies((key) => ({
          shop: Frond.Dependency.on(Shop, { id: key.shopId }),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.shop.result);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const a = runtime.handle(Orders, { shopId: "a" });
    const b = runtime.handle(Orders, { shopId: "b" });
    expect((await run(a.read)).result).toBe("a");
    expect((await run(b.read)).result).toBe("b");
    await run(runtime.handle(Shop, { id: "a" }).evict);
    expect(stateOf(realm, a)).toEqual({ _tag: "Idle" });
    expect(stateOf(realm, b)).toEqual({ _tag: "Ready", value: "b" });
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a keyed node may read another key of its own class", async () => {
    const { runtime, failures } = host();
    class Page extends Frond.Node(
      {
        name: "Page",
        key: Frond.Key.structure<{ readonly index: number }>(),
        result: Frond.Result.type<number[]>(),
        dependencies: Frond.Dependencies(
          (key): Readonly<Record<string, AnyKeyed>> =>
            key.index === 0 ? {} : { previous: Frond.Dependency.on(Page, { index: key.index - 1 }) }
        ),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            const previous = ctx.dependencies["previous"];
            const before = previous === undefined ? [] : (previous.result as ReadonlyArray<number>);
            return yield* Effect.succeed([...before, ctx.key.index]);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect((await run(runtime.handle(Page, { index: 2 }).read)).result).toEqual([0, 1, 2]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  // Each dependency's close waits on its dependents' closes, so an evict at the bottom of a chain
  // ends every level above it. Three thousand levels of closes is past what one call stack holds.
  test("an evict at the bottom of a chain three thousand deep closes every level, and the top reads again", async () => {
    const { realm, runtime, failures } = host();
    const depth = 3000;
    let acquires = 0;
    class Level extends Frond.Node(
      {
        name: "Level",
        key: Frond.Key.structure<{ readonly index: number }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(
          (key): Readonly<Record<string, AnyKeyed>> =>
            key.index === 0 ? {} : { below: Frond.Dependency.on(Level, { index: key.index - 1 }) }
        ),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquires += 1;
            return yield* Effect.succeed(ctx.key.index);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const top = runtime.handle(Level, { index: depth });
    expect((await run(top.read)).result).toBe(depth);
    expect(acquires).toBe(depth + 1);

    await run(runtime.handle(Level, { index: 0 }).evict);
    expect((await run(top.read)).result).toBe(depth);
    expect(acquires).toBe(2 * (depth + 1));
    expect(stateOf(realm, top)._tag).toBe("Ready");
    await run(runtime.stop);
    expect(failures).toEqual([]);
  }, 30_000);

  test("a key that reaches itself again is a cycle, and no body runs", async () => {
    const { runtime, failures } = host();
    const bodies: Array<number> = [];
    class Ring extends Frond.Node(
      {
        name: "Ring",
        key: Frond.Key.structure<{ readonly at: number }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(
          (key): Readonly<Record<string, AnyKeyed>> => ({
            next: Frond.Dependency.on(Ring, { at: (key.at + 1) % 2 }),
          })
        ),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            bodies.push(ctx.key.at);
            return yield* Effect.succeed(ctx.key.at);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Folder extends Frond.Node(
      {
        name: "Folder",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(
          (key): Readonly<Record<string, AnyKeyed>> => ({
            parent: Frond.Dependency.on(Folder, key),
          })
        ),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push(-1);
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(await errorOf(runtime.handle(Ring, { at: 0 }).read)).toEqual({
      _tag: "Defect",
      defect: new DependencyCycle({ path: ["Ring", "Ring", "Ring"] }),
    });
    expect(await errorOf(runtime.handle(Folder, { id: "root" }).read)).toEqual({
      _tag: "Defect",
      defect: new DependencyCycle({ path: ["Folder", "Folder"] }),
    });
    expect(bodies).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });

  test("a key from dependencies(key) that is not plain data answers the read a Defect with its TypeError", async () => {
    const { runtime, failures } = host();
    const bodies: Array<string> = [];
    class Shop extends Frond.Node(
      {
        name: "Shop",
        key: Frond.Key.structure<{ readonly id: string }>(),
        result: Frond.Result.type<string>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            bodies.push("Shop");
            return yield* Effect.succeed(ctx.key.id);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Orders extends Frond.Node(
      {
        name: "Orders",
        key: Frond.Key.structure<{ readonly shopId: string }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(() => ({
          shop: Frond.Dependency.on(Shop, { id: new Date(0) } as unknown as {
            readonly id: string;
          }),
        })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            bodies.push("Orders");
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await errorOf(runtime.handle(Orders, { shopId: "a" }).read);
    expect(error._tag).toBe("Defect");
    const defect = error._tag === "Defect" ? error.defect : undefined;
    expect(defect).toBeInstanceOf(TypeError);
    expect(String(defect)).toContain("key.id");
    expect(bodies).toEqual([]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
  test("a read canceled after its request reached the node still loads the whole tree", async () => {
    const { runtime, failures } = host();
    const gate = open();
    let acquired = 0;
    // A binary tree of levels: each level above the bottom depends on two of the level below, and
    // the bottom level's acquire waits on `gate`.
    class Level extends Frond.Node(
      {
        name: "Level",
        key: Frond.Key.structure<{ readonly index: number; readonly id: string }>(),
        result: Frond.Result.type<number>(),
        dependencies: Frond.Dependencies(
          (key): Readonly<Record<string, AnyKeyed>> =>
            key.index === 0
              ? {}
              : {
                  left: Frond.Dependency.on(Level, { index: key.index - 1, id: `${key.id}L` }),
                  right: Frond.Dependency.on(Level, { index: key.index - 1, id: `${key.id}R` }),
                }
        ),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            acquired += 1;
            if (ctx.key.index === 0) {
              yield* Deferred.await(gate);
            }
            return yield* Effect.succeed(ctx.key.index);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const depth = 6;
    const whole = 2 ** (depth + 1) - 1;
    const controller = new AbortController();
    const reading = Frond.runEffect(runtime.handle(Level, { index: depth, id: "a" }).read, {
      signal: controller.signal,
    });
    // The read's request has reached the node, and its load waits on the bottom level.
    await run(turns);
    controller.abort();
    expect(await reading).toEqual({ _tag: "Interrupted", reason: "Aborted" });
    // The load belongs to the node, not to the reader that left, so it runs to the end.
    release(gate);
    for (let round = 0; round < depth + 10; round += 1) {
      await run(turns);
    }
    const inspected = runtime.inspect();
    expect([acquired, inspected.filter((entry) => entry.state === "Ready").length]).toEqual([
      whole,
      whole,
    ]);
    await run(runtime.stop);
    expect(failures).toEqual([]);
  });
});

// Type contracts: each refusal sits beside the body that compiles.
export const contracts = () => {
  class Transport extends Frond.Node(
    {
      name: "Transport",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<{ url: string }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ url: "ws://desk" });
        },
        { timeout: "unbounded" }
      ),
      operations: {
        send: Frond.Operation(
          function* (_ctx, message: string) {
            return yield* Effect.succeed(message.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  class Session extends Frond.Node(
    {
      name: "Session",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const url: string = ctx.dependencies.transport.result.url;
          const sent: Effect.Effect<number, Frond.ReadError> =
            ctx.dependencies.transport.operations.send("hello");
          // @ts-expect-error a dependency the node does not declare
          const storage = ctx.dependencies.storage;
          // @ts-expect-error a view holds no evict
          const evict = ctx.dependencies.transport.evict;
          // @ts-expect-error a view call takes the operation's input
          const wrong = ctx.dependencies.transport.operations.send(1);
          return yield* Effect.succeed([url, sent, storage, evict, wrong] as const);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        ping: Frond.Operation(
          function* (ctx) {
            return yield* ctx.dependencies.transport.operations.send("ping");
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}
  // A node with dependencies can fail with DependencyFailed; one without cannot.
  const session: Frond.NodeClass<unknown, Frond.DependencyFailed | Frond.NodeConstructionFailed> =
    Session;
  const plain: Frond.NodeClass<{ readonly url: string }, Frond.NodeConstructionFailed> = Transport;
  // @ts-expect-error a node with dependencies can fail
  // @effect-diagnostics-next-line missingEffectError:off
  const unfailing: Frond.NodeClass<unknown, Frond.NodeConstructionFailed> = Session;

  Frond.Node(
    {
      name: "Record",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error dependencies is a function answering the record
      dependencies: { transport: Transport },
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "NotANode",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error a dependency is a node class
      dependencies: Frond.Dependencies(() => ({ transport: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "NoContext",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          // @ts-expect-error a node without dependencies has none in its context
          const transport = ctx.dependencies.transport;
          return yield* Effect.succeed(transport);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // An acquire typed for a dependency elsewhere does not declare it: only `dependencies` does.
  const elsewhere = Frond.Acquire<
    Effect.Effect<string>,
    string,
    "unbounded",
    { readonly transport: Frond.KeyedDependency<typeof Transport> }
  >(
    function* (ctx) {
      return yield* Effect.succeed(ctx.dependencies.transport.result.url);
    },
    { timeout: "unbounded" }
  );
  Frond.Node(
    { name: "Undeclared", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
    // @ts-expect-error the acquire reads a dependency the node does not declare
    { acquire: elsewhere }
  );
  class Shop extends Frond.Node(
    {
      name: "Shop",
      key: Frond.Key.structure<{ readonly id: string }>(),
      result: Frond.Result.type<{ title: string }>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed({ title: "shop" });
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<string>(),
      dependencies: Frond.Dependencies((key) => ({
        shop: Frond.Dependency.on(Shop, { id: key.shopId }),
      })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const title: string = ctx.dependencies.shop.result.title;
          return yield* Effect.succeed(title);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "Bare",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error a keyed dependency names its key
      dependencies: Frond.Dependencies(() => ({ shop: Shop })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "Mistyped",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      // @ts-expect-error the dependency's key has its declared type
      dependencies: Frond.Dependencies(() => ({ shop: Frond.Dependency.on(Shop, { id: 1 }) })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "BareSingleton",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error every dependency is named through `Dependency.on`, a node without a key too
      dependencies: Frond.Dependencies(() => ({ transport: Transport })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "KeyLeftOut",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      // @ts-expect-error a keyed dependency's key is not left out
      dependencies: Frond.Dependencies(() => ({ shop: Frond.Dependency.on(Shop) })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  Frond.Node(
    {
      name: "KeyForSingleton",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<unknown>(),
      dependencies: Frond.Dependencies(() => ({
        // @ts-expect-error a node without a key is named with none
        transport: Frond.Dependency.on(Transport, undefined),
      })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // A node without a key is named through `Dependency.on` with no key.
  Frond.Node(
    {
      name: "Through",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
      dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          const url: string = ctx.dependencies.transport.result.url;
          return yield* Effect.succeed(url);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  return [session, plain, unfailing];
};

describe("a cycle made by data", () => {
  type FolderKey = { readonly id: string; readonly parent?: string };
  type Link = Frond.KeyedDependency<Frond.NodeClass<unknown, unknown, unknown, unknown>>;

  test("two keys that name each other as parent are refused as a cycle, and stop returns", () =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          class Folder extends Frond.Node(
            {
              name: "Folder",
              key: Frond.Key.structure<FolderKey>(),
              result: Frond.Result.type<string>(),
              dependencies: Frond.Dependencies(
                (key): Readonly<Record<string, Link>> =>
                  key.parent === undefined
                    ? {}
                    : { parent: Frond.Dependency.on(Folder, { id: key.parent, parent: key.id }) }
              ),
            },
            {
              acquire: Frond.Acquire(
                function* (context) {
                  return yield* Effect.succeed(context.key.id);
                },
                { timeout: "1 second" }
              ),
            }
          ) {}
          const runtime = yield* Testing.start({ closeTimeout: "1 second" });
          const first = runtime.handle(Folder, { id: "a", parent: "b" });
          // A key that names no parent is a folder of its own, with no dependency.
          expect(runtime.handle(Folder, { id: "b" })).not.toBe(
            runtime.handle(Folder, { id: "b", parent: "a" })
          );
          const advance = Effect.gen(function* () {
            for (let turn = 0; turn < 100; turn++) yield* Effect.yieldNow;
            yield* TestClock.adjust("5 seconds");
          });
          const read = yield* Effect.forkChild(
            Effect.timeoutOption(Effect.flip(first.read), "4 seconds"),
            { startImmediately: true }
          );
          yield* advance;
          const answer = yield* Fiber.join(read);
          const stop = yield* Effect.forkChild(Effect.timeoutOption(runtime.stop, "4 seconds"), {
            startImmediately: true,
          });
          yield* advance;
          const stopped = yield* Fiber.join(stop);
          expect({ read: answer._tag, stop: stopped._tag }).toEqual({ read: "Some", stop: "Some" });
          if (answer._tag === "Some") {
            expect(answer.value).toEqual({
              _tag: "Defect",
              defect: new DependencyCycle({ path: ["Folder", "Folder", "Folder"] }),
            });
          }
        }),
        TestClock.layer()
      )
    ));
});
