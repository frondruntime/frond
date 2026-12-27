import { describe, expect, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import { Box, Realm } from "@frondruntime/sorus-effect";
import { Effect, Equal, Exit, Fiber, Hash, HashSet } from "effect";
import { TestClock } from "effect/testing";
import { DependencyFailed } from "../src/dependency";
import { Frond } from "../src/index";
import { NodeConstructionFailed } from "../src/nodeBase";
import { replacementsOf } from "../src/runtime/runtime";
import { Testing } from "../src/testing";
import { readyResult } from "./readyResult";
import { turns } from "./runtime/runtimeTestFixtures";

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** A value that could fail as `E`, typed so, though it never does. */
const mayFail = <A, E>(value: A): Effect.Effect<A, E> => Effect.succeed(value);

/**
 * An instance's dependencies as code outside its class could still reach them past the type
 * check, where the type allows them only to the node's own class: a replaced node's refusal is for
 * that reader.
 */
const dependenciesOf = (instance: object): Readonly<Record<string, { readonly result: string }>> =>
  (
    instance as unknown as {
      readonly dependencies: Readonly<Record<string, { readonly result: string }>>;
    }
  ).dependencies;

class Quote extends Frond.Node(
  {
    name: "Quote",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<number>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* mayFail<number, "offline">(100);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Desk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
    dependencies: Frond.Dependencies(() => ({ quote: Frond.Dependency.on(Quote) })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed(`desk at ${ctx.dependencies.quote.result}`);
      },
      { timeout: "unbounded" }
    ),
  }
) {}

describe("a test runtime", () => {
  test("reads a node, and its realm reads the node's state", async () => {
    await using runtime = await run(Testing.start());
    const quote = runtime.handle(Quote);
    expect((await run(quote.read)).result).toBe(100);
    expect(readyResult(Realm.untracked(runtime.realm, (read) => read(quote.state)))).toEqual({
      _tag: "Ready",
      value: 100,
    });
  });

  test("stops when its block ends, so a later read answers Stopped", async () => {
    const stopped = await (async () => {
      await using runtime = await run(Testing.start());
      expect((await run(runtime.handle(Quote).read)).result).toBe(100);
      return runtime;
    })();
    const exit = await Effect.runPromiseExit(stopped.handle(Quote).read);
    expect(exit).toEqual(Exit.fail({ _tag: "Interrupted", reason: "Stopped" }));
  });

  test("stop dies with every defect the scheduler reported", async () => {
    const defect = new Error("feed lost");
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(defect);
        }),
      }
    ) {}
    const runtime = await run(Testing.start());
    await run(runtime.handle(Ticker).read);
    await run(turns);
    const exit = await Effect.runPromiseExit(runtime.stop);
    expect(Exit.isFailure(exit)).toBe(true);
    const died = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    const error = died?._tag === "Die" ? died.defect : undefined;
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([defect]);
  });

  test("a block ends with a defect reported while its runtime stops", async () => {
    const broken = new Error("socket close failed");
    class Socket extends Frond.Node(
      {
        name: "Socket",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() => Effect.die(broken));
            return 1;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const ended = await (async () => {
      await using runtime = await run(Testing.start());
      await run(runtime.handle(Socket).read);
    })().then(
      () => undefined,
      (error: unknown) => error
    );
    expect(ended).toBeInstanceOf(AggregateError);
    expect((ended as AggregateError).errors).toEqual([broken]);
  });

  test("a defect fails one stop, so the block's end after it does not fail again", async () => {
    const defect = new Error("feed lost");
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(1);
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.die(defect);
        }),
      }
    ) {}
    await using runtime = await run(Testing.start());
    await run(runtime.handle(Feed).read);
    await run(turns);
    const exit = await Effect.runPromiseExit(runtime.stop);
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("a watcher that throws throws on the write's stack, and stop dies with it", async () => {
    const thrown = new Error("watcher broke");
    const runtime = await run(Testing.start());
    const quote = runtime.handle(Quote);
    Realm.watch(
      runtime.realm,
      (read) => read(quote.state)._tag,
      (tag) => {
        if (tag === "Ready") {
          throw thrown;
        }
        return undefined;
      }
    );
    expect((await run(quote.read)).result).toBe(100);
    const exit = await Effect.runPromiseExit(runtime.stop);
    const died = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    const error = died?._tag === "Die" ? died.defect : undefined;
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([thrown]);
  });

  test("moves time with the test clock the caller provides", () =>
    run(
      Effect.provide(
        Effect.gen(function* () {
          class Delayed extends Frond.Node(
            {
              name: "Delayed",
              key: Frond.Key.singleton(),
              result: Frond.Result.type<number>(),
            },
            {
              acquire: Frond.Acquire(
                function* () {
                  yield* Effect.sleep("1 second");
                  return 7;
                },
                { timeout: "unbounded" }
              ),
            }
          ) {}
          const runtime = yield* Testing.start();
          const reader = yield* Effect.forkChild(runtime.handle(Delayed).read);
          yield* TestClock.adjust("1 second");
          expect((yield* Fiber.join(reader)).result).toBe(7);
          yield* runtime.stop;
        }),
        TestClock.layer()
      )
    ));
});

describe("a replaced node", () => {
  class FakeQuote extends Frond.Node(
    {
      name: "FakeQuote",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(42);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}

  test("its handle reads the fake's value", async () => {
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Quote, FakeQuote)] })
    );
    expect((await run(runtime.handle(Quote).read)).result).toBe(42);
  });

  test("a dependent reads the fake", async () => {
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Quote, FakeQuote)] })
    );
    expect((await run(runtime.handle(Desk).read)).result).toBe("desk at 42");
  });

  test("a dependent's DependencyFailed names the original class", async () => {
    class Offline extends Frond.Node(
      {
        name: "Offline",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            const offline: Effect.Effect<number, "offline"> = Effect.fail("offline");
            return yield* offline;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(Testing.start({ replace: [Testing.replace(Quote, Offline)] }));
    const error = await run(Effect.flip(runtime.handle(Desk).read));
    expect(error).toEqual({
      _tag: "Failed",
      failure: new DependencyFailed({ dependency: "Quote", failure: "offline" }),
    });
  });

  /** How often each body under `Client` ran; a fake of `Client` leaves them all at zero. */
  const ran = { env: 0, transport: 0, live: 0 };

  class Env extends Frond.Node(
    { name: "Env", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
    {
      acquire: Frond.Acquire(
        function* () {
          ran.env += 1;
          return yield* Effect.succeed("wss://example.test");
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}

  class Transport extends Frond.Node(
    {
      name: "Transport",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
      dependencies: Frond.Dependencies(() => ({ env: Frond.Dependency.on(Env) })),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          ran.transport += 1;
          return yield* Effect.succeed(ctx.dependencies.env.result);
        },
        { timeout: "unbounded" }
      ),
      live: Frond.Live(function* () {
        ran.live += 1;
        yield* Effect.void;
      }),
    }
  ) {}

  class Client extends Frond.Node(
    {
      name: "Client",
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
      operations: {
        url: Frond.Operation(
          function* (ctx) {
            return yield* Effect.succeed(ctx.dependencies.transport.result);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}

  class FakeClient extends Frond.Node(
    { name: "FakeClient", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed("offline");
        },
        { timeout: "unbounded" }
      ),
      operations: {
        url: Frond.Operation(
          function* () {
            return yield* Effect.succeed("offline");
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}

  const refused = (fake: string) =>
    new TypeError(
      `frond: Client was replaced by ${fake}; a fake has no dependencies, so transport cannot be read`
    );

  test("one fake stands in for the whole subgraph under it", async () => {
    Object.assign(ran, { env: 0, transport: 0, live: 0 });
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Client, FakeClient)] })
    );
    const client = runtime.handle(Client);
    expect((await run(client.read)).result).toBe("offline");
    expect(await run(client.operations.url())).toBe("offline");
    await run(Testing.settle(runtime));
    expect(ran).toEqual({ env: 0, transport: 0, live: 0 });
    expect(
      runtime.collected.flatMap((event) => (event._tag === "AcquireStarted" ? [event.node] : []))
    ).toEqual(["Client"]);
    expect(runtime.inspect().map((entry) => entry.node)).toEqual(["Client"]);
  });

  test("reading a replaced node's dependency names the replacement", async () => {
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Client, FakeClient)] })
    );
    const client = await run(runtime.handle(Client).read);
    expect(() => dependenciesOf(client)["transport"]).toThrow(refused("FakeClient"));
    // Printing or matching the instance reads nothing through the record.
    expect(() => Bun.inspect(client)).not.toThrow();
    expect(client).toEqual(client);
    expect(client).toMatchObject({ result: "offline" });
  });

  test("a dependent reading through a replaced node's view dies with that error", async () => {
    class Screen extends Frond.Node(
      {
        name: "Screen",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ client: Frond.Dependency.on(Client) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            const { node } = ctx.dependencies.client;
            return yield* Effect.succeed(dependenciesOf(node)["transport"]?.result ?? "");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(
      Testing.start({ replace: [Testing.replace(Client, FakeClient)] })
    );
    expect(await run(Effect.flip(runtime.handle(Screen).read))).toEqual({
      _tag: "Defect",
      defect: refused("FakeClient"),
    });
  });

  test("a ready fake refuses the same read, from its instance and from a kept operation", async () => {
    await using runtime = await run(
      Testing.start({ replace: [Testing.ready(Client, () => "ready")] })
    );
    const client = runtime.handle(Client);
    const instance = await run(client.read);
    expect(() => dependenciesOf(instance)["transport"]).toThrow(refused("a ready fake"));
    expect(await run(Effect.flip(client.operations.url()))).toEqual({
      _tag: "Defect",
      defect: refused("a ready fake"),
    });
  });

  test("a ready fake of a class whose body reads a dependency fails to construct", async () => {
    class Eager extends Frond.Node(
      {
        name: "Client",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ transport: Frond.Dependency.on(Transport) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("eager");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {
      readonly url = this.dependencies.transport.result;
    }
    await using runtime = await run(
      Testing.start({ replace: [Testing.ready(Eager, () => "ready")] })
    );
    const error = await run(Effect.flip(runtime.handle(Eager).read));
    const failure = error._tag === "Failed" ? error.failure : undefined;
    expect(failure).toBeInstanceOf(NodeConstructionFailed);
    const { cause } = failure as NodeConstructionFailed;
    expect((cause as Error).message).toBe(refused("a ready fake").message);
  });

  const forms = [
    ["a replaced class", () => Testing.replace(Client, FakeClient), "FakeClient"],
    ["a ready fake", () => Testing.ready(Client, () => "ready"), "a ready fake"],
  ] as const;

  type Views = Readonly<Record<string, { readonly result: string }>>;

  for (const [form, make] of forms) {
    test(`${form} can be hashed and put in a HashSet`, async () => {
      await using runtime = await run(Testing.start({ replace: [make()] }));
      const client = await run(runtime.handle(Client).read);

      expect(Hash.hash(client)).toBeNumber();
      expect(HashSet.has(HashSet.make(client), client)).toBe(true);
      expect(Hash.hash(dependenciesOf(client))).toBeNumber();
      expect(Equal.equals(dependenciesOf(client), {})).toBe(false);
    });

    test(`${form} can be compared across incarnations and written to a box`, async () => {
      await using runtime = await run(Testing.start({ replace: [make()] }));
      const handle = runtime.handle(Client);
      const first = await run(handle.read);
      const $client = Box.make(runtime.realm, first, { equals: Equal.equals });
      await run(handle.evict);
      const second = await run(handle.read);

      expect(second).not.toBe(first);
      expect(Equal.equals(first, second)).toBe(false);
      Realm.update(runtime.realm, (_read, write) => write($client, second));
      expect(Realm.untracked(runtime.realm, (read) => read($client))).toBe(second);
    });

    test(`${form} can be copied and serialized as an instance`, async () => {
      await using runtime = await run(Testing.start({ replace: [make()] }));
      const client = await run(runtime.handle(Client).read);

      expect(JSON.parse(JSON.stringify(client))).toMatchObject({ result: client.result });
      expect(JSON.parse(JSON.stringify({ client }))).toMatchObject({
        client: { result: client.result },
      });
      expect(Reflect.ownKeys(client)).not.toContain("dependencies");
      expect(Object.keys(client)).not.toContain("dependencies");
      expect({ ...client }).not.toHaveProperty("dependencies");
    });
  }

  test("comparing two different fakes produces an ordinary assertion failure", async () => {
    await using replaced = await run(
      Testing.start({ replace: [Testing.replace(Client, FakeClient)] })
    );
    await using ready = await run(
      Testing.start({ replace: [Testing.ready(Client, () => "ready")] })
    );
    const first = await run(replaced.handle(Client).read);
    const second = await run(ready.handle(Client).read);

    // A terminal that shows color gets the message with color codes, so they are removed first.
    let message = "";
    try {
      expect(first).toEqual(second);
    } catch (error) {
      message = stripVTControlCharacters(error instanceof Error ? error.message : String(error));
    }
    expect(message).toContain("expect(received).toEqual(expected)");
  });

  // Every way to copy or list the record, none of which may answer an empty one.
  const listings: ReadonlyArray<readonly [string, (views: Views) => unknown]> = [
    ["spread", (views) => ({ ...views })],
    ["assign", (views) => Object.assign({}, views)],
    [
      "rest",
      (views) => {
        const { ...rest } = views;
        return rest;
      },
    ],
    ["entries", (views) => Object.entries(views)],
    ["keys", (views) => Object.keys(views)],
    ["own names", (views) => Object.getOwnPropertyNames(views)],
    [
      "for in",
      (views) => {
        const names: Array<string> = [];
        for (const name in views) {
          names.push(name);
        }
        return names;
      },
    ],
  ];

  for (const [form, make, fake] of forms) {
    const because = `frond: Client was replaced by ${fake}; a fake has no dependencies, so`;

    test(`${form}'s dependencies cannot be copied or listed`, async () => {
      await using runtime = await run(Testing.start({ replace: [make()] }));
      const client = await run(runtime.handle(Client).read);
      const views = dependenciesOf(client);
      for (const [name, list] of listings) {
        expect(() => list(views), name).toThrow(`${because} they cannot be listed`);
      }
      expect(() => ({ ...views })["transport"]?.result).toThrow(because);
      expect(() => expect(views).toEqual({})).toThrow(because);
      expect(() => JSON.stringify(views)).toThrow(`${because} toJSON cannot be read`);
      // A proxy cannot be cloned, so this one fails with the platform's own error.
      expect(() => structuredClone(views)).toThrow(DOMException);
    });

    test(`${form} refuses every name, declared or not`, async () => {
      await using runtime = await run(Testing.start({ replace: [make()] }));
      const views = dependenciesOf(await run(runtime.handle(Client).read));
      for (const name of ["transport", "other", "toJSON", "then", "constructor"]) {
        const message = `${because} ${name} cannot be read`;
        expect(() => views[name], name).toThrow(message);
        expect(() => name in views, name).toThrow(message);
        expect(() => Object.prototype.hasOwnProperty.call(views, name), name).toThrow(message);
      }
    });

    test(`${form} never runs the original's declaration`, async () => {
      let declared = 0;
      class Member extends Frond.Node(
        {
          name: "Member",
          key: Frond.Key.structure<{ readonly room: string }>(),
          result: Frond.Result.type<string>(),
          dependencies: Frond.Dependencies(
            (_key: { readonly room: string }): { transport?: never } => {
              declared += 1;
              throw new Error("no such room");
            }
          ),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed("member");
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      class FakeMember extends Frond.Node(
        {
          name: "FakeMember",
          key: Frond.Key.structure<{ readonly room: string }>(),
          result: Frond.Result.type<string>(),
        },
        {
          acquire: Frond.Acquire(
            function* () {
              return yield* Effect.succeed("fake");
            },
            { timeout: "unbounded" }
          ),
        }
      ) {}
      const replacement =
        fake === "a ready fake"
          ? Testing.ready(Member, () => "ready")
          : Testing.replace(Member, FakeMember);
      await using runtime = await run(Testing.start({ replace: [replacement] }));
      const member = await run(runtime.handle(Member, { room: "lobby" }).read);
      expect(() => dependenciesOf(member)["transport"]).toThrow("so transport cannot be read");
      expect(declared).toBe(0);
    });
  }

  test("a kept ready operation that copies its views dies with the error", async () => {
    class Reader extends Frond.Node(
      {
        name: "Client",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ env: Frond.Dependency.on(Env) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("real");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          url: Frond.Operation(
            function* (ctx) {
              const views = { ...ctx.dependencies };
              return yield* Effect.succeed(views.env.result);
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    await using runtime = await run(
      Testing.start({ replace: [Testing.ready(Reader, () => "ready")] })
    );
    expect(await run(Effect.flip(runtime.handle(Reader).operations.url()))).toEqual({
      _tag: "Defect",
      defect: new TypeError(
        "frond: Client was replaced by a ready fake; a fake has no dependencies, so they cannot be listed"
      ),
    });
  });

  test("replacing a fake leaves the original's fake as it was", async () => {
    class Other extends Frond.Node(
      { name: "Other", key: Frond.Key.singleton(), result: Frond.Result.type<string>() },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("other");
          },
          { timeout: "unbounded" }
        ),
        operations: {
          url: Frond.Operation(
            function* () {
              return yield* Effect.succeed("other");
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    await using runtime = await run(
      Testing.start({
        replace: [Testing.replace(Client, FakeClient), Testing.replace(FakeClient, Other)],
      })
    );
    expect((await run(runtime.handle(Client).read)).result).toBe("offline");
  });

  test("a runtime with nothing replaced keeps no replacement map", async () => {
    expect(await run(replacementsOf([]))).toBeUndefined();
  });

  test("a fake that declares dependencies is refused", () => {
    class FakeDesk extends Frond.Node(
      {
        name: "FakeDesk",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<string>(),
        dependencies: Frond.Dependencies(() => ({ quote: Frond.Dependency.on(Quote) })),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed("fake desk");
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    expect(() => Testing.replace(Desk, FakeDesk)).toThrow(TypeError);
  });

  test("a class replaced twice is refused", async () => {
    const exit = await Effect.runPromiseExit(
      Testing.start({
        replace: [Testing.replace(Quote, FakeQuote), Testing.replace(Quote, FakeQuote)],
      })
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("collected events", () => {
  test("a test runtime collects its events from its start, in order", async () => {
    await using runtime = await run(Testing.start());
    await run(runtime.handle(Quote).read);
    const ended = await run(runtime.awaitEvent((event) => event._tag === "AcquireEnded"));
    expect(ended).toMatchObject({ node: "Quote", incarnation: 1, end: "Success" });
    expect(runtime.collected.map((event) => event._tag)).toEqual([
      "AcquireStarted",
      "AcquireEnded",
    ]);
    expect(runtime.collected.map((event) => event.seq)).toEqual([1, 2]);
  });

  test("a test runtime collects the reports it delivers, each the one Report.from finds", async () => {
    await using runtime = await run(Testing.start());
    class Broken extends Frond.Node(
      {
        name: "Broken",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<never>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.fail("offline" as const);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const error = await run(Effect.flip(runtime.handle(Broken).read));
    await run(turns);
    expect(runtime.reported.map((report) => report.node?.name)).toEqual(["Broken"]);
    expect(runtime.reported[0]).toBe(Frond.Report.from(error));
  });

  test("awaitEvent waits for an event not yet emitted", async () => {
    await using runtime = await run(Testing.start());
    const closed = Effect.runPromise(
      runtime.awaitEvent((event) => event._tag === "CloseEnded" && event.node === "Quote")
    );
    const quote = runtime.handle(Quote);
    await run(quote.read);
    await run(quote.evict);
    expect(await closed).toMatchObject({ _tag: "CloseEnded", end: "Success" });
  });
});

/** Waits for the host's timers, outside anything the runtime or a test clock tracks. */
const later = (milliseconds: number): Effect.Effect<void> =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

describe("settle", () => {
  test("answers once a call no one awaits, and the acquires it started, have ended", async () => {
    await using runtime = await run(Testing.start());
    const log: Array<string> = [];
    class Slow extends Frond.Node(
      {
        name: "Slow",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* later(5);
            log.push("acquired");
            return 0;
          },
          { timeout: "unbounded" }
        ),
        operations: {
          save: Frond.Operation(
            function* () {
              yield* later(5);
              log.push("saved");
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    Effect.runFork(runtime.handle(Slow).operations.save());
    await run(Testing.settle(runtime));
    expect(log).toEqual(["acquired", "saved"]);
    expect(runtime.collected.map((event) => event._tag)).toEqual([
      "AcquireStarted",
      "AcquireEnded",
      "CallStarted",
      "CallEnded",
    ]);
  });

  test("waits for an evicted node's close, and its finalizers, to end", async () => {
    await using runtime = await run(Testing.start());
    const log: Array<string> = [];
    class Held extends Frond.Node(
      {
        name: "Held",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            yield* Effect.addFinalizer(() =>
              later(5).pipe(Effect.andThen(Effect.sync(() => log.push("released"))))
            );
            return 0;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const held = runtime.handle(Held);
    await run(held.read);
    Effect.runFork(held.evict);
    await run(Testing.settle(runtime));
    expect(log).toEqual(["released"]);
    expect(runtime.collected.at(-1)).toMatchObject({ _tag: "CloseEnded", end: "Success" });
  });

  test("answers while a live body runs, since live runs for its incarnation's life", async () => {
    await using runtime = await run(Testing.start());
    class Ticker extends Frond.Node(
      {
        name: "Ticker",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            return yield* Effect.succeed(0);
          },
          { timeout: "unbounded" }
        ),
        live: Frond.Live(function* () {
          yield* Effect.never;
        }),
      }
    ) {}
    await run(runtime.handle(Ticker).read);
    await run(Testing.settle(runtime));
    expect(runtime.collected.map((event) => event._tag)).toContain("LiveStarted");
  });

  test("answers after a test reads more nodes at once than a sink's default queue holds", async () => {
    await using runtime = await run(Testing.start());
    class Room extends Frond.Node(
      {
        name: "Room",
        key: Frond.Key.structure<{ readonly room: number }>(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            return yield* Effect.succeed(ctx.key.room);
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    const rooms = Array.from({ length: 1500 }, (_, room) => runtime.handle(Room, { room }).read);
    await run(Effect.all(rooms, { concurrency: "unbounded" }));
    const answer = await Promise.race([
      run(Testing.settle(runtime)).then(() => "settled"),
      run(later(1000)).then(() => "waiting"),
    ]);
    expect(answer).toBe("settled");
    expect(runtime.collected.length).toBe(3000);
  });

  test("answers at once on a runtime with no work and on one that stopped", async () => {
    const runtime = await run(Testing.start());
    await run(Testing.settle(runtime));
    await run(runtime.stop);
    await run(Testing.settle(runtime));
  });
});

describe("a ready fake", () => {
  /** A session whose name is a box, renamed by a method on the result. */
  const session = (realm: Realm, user: string) => {
    const name = Box.make(realm, user);
    return {
      name,
      rename(next: string): void {
        Realm.update(realm, (_read, write) => {
          write(name, next);
        });
      },
    };
  };

  /** How many times an original acquire below reached its server. */
  let reached = 0;

  class Session extends Frond.Node(
    {
      name: "Session",
      key: Frond.Key.structure<{ readonly user: string }>(),
      result: Frond.Result.type<{ name: Box<string>; rename(next: string): void }>(),
    },
    {
      acquire: Frond.Acquire(
        function* (ctx) {
          reached += 1;
          yield* mayFail<void, "offline">(undefined);
          return session(ctx.realm, ctx.key.user);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        rename: Frond.Operation(
          function* (ctx, next: string) {
            ctx.result.rename(next);
            return yield* Effect.void;
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  ) {}

  test("answers the value it makes, and reads none of the original's dependencies", async () => {
    class Offline extends Frond.Node(
      {
        name: "Offline",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<number>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            const offline: Effect.Effect<number, "offline"> = Effect.fail("offline");
            return yield* offline;
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    await using runtime = await run(
      Testing.start({
        replace: [Testing.replace(Quote, Offline), Testing.ready(Desk, () => "desk at 1")],
      })
    );
    expect((await run(runtime.handle(Desk).read)).result).toBe("desk at 1");
    expect(runtime.collected.some((event) => "node" in event && event.node === "Quote")).toBe(
      false
    );
  });

  test("makes its value in the runtime's realm from the instance's key, and keeps operations", async () => {
    await using runtime = await run(
      Testing.start({
        replace: [Testing.ready(Session, (ctx) => session(ctx.realm, ctx.key.user))],
      })
    );
    const ada = runtime.handle(Session, { user: "ada" });
    const value = (await run(ada.read)).result;
    expect(Realm.untracked(runtime.realm, (read) => read(value.name))).toBe("ada");
    await run(ada.operations.rename("grace"));
    expect(Realm.untracked(runtime.realm, (read) => read(value.name))).toBe("grace");
    expect(reached).toBe(0);
  });
});

// The fake's types must match the original's: the result, the operations, the key, the params
// and the refresh; only its failures may be narrower. Not run, only compiled.
export const fits = () => {
  class Orders extends Frond.Node(
    {
      name: "Orders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, "offline" | "denied">([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const same = Frond.Node(
    {
      name: "FakeOrders",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, "offline">([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  const narrower = Testing.replace(Orders, same);

  const otherResult = Frond.Node(
    {
      name: "OtherResult",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<number>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake answers the original's result
  const result = Testing.replace(Orders, otherResult);

  const noOperation = Frond.Node(
    {
      name: "NoOperation",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, never>([]);
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake declares the original's operations
  const operations = Testing.replace(Orders, noOperation);

  const otherKey = Frond.Node(
    {
      name: "OtherKey",
      key: Frond.Key.structure<{ readonly shopId: number }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, never>([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake takes the original's key
  const key = Testing.replace(Orders, otherKey);

  const noRefresh = Frond.Node(
    {
      name: "NoRefresh",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, never>([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
    }
  );
  // @ts-expect-error the fake refreshes when the original does
  const refresh = Testing.replace(Orders, noRefresh);

  const otherParams = Frond.Node(
    {
      name: "OtherParams",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: "first" })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, never>([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake takes the original's params
  const params = Testing.replace(Orders, otherParams);

  const narrowerResult = Frond.Node(
    {
      name: "NarrowerResult",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly "open"[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<"open">, never>([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake answers exactly the original's result, not a narrower one
  const narrowerValue = Testing.replace(Orders, narrowerResult);

  const extraOperation = Frond.Node(
    {
      name: "ExtraOperation",
      key: Frond.Key.structure<{ readonly shopId: string }>(),
      result: Frond.Result.type<readonly string[]>(),
      params: Frond.Params(() => ({ page: 1 })),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<ReadonlyArray<string>, never>([]);
        },
        { timeout: "unbounded" }
      ),
      operations: {
        cancel: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input.length);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
        archive: Frond.Operation(
          function* (_ctx, input: string) {
            return yield* Effect.succeed(input);
          },
          { timeout: "unbounded", admission: "queue" }
        ),
      },
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake declares only the original's operations
  const extra = Testing.replace(Orders, extraOperation);

  const wider = Frond.Node(
    {
      name: "Wider",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<number, "unplugged">(1);
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake fails only as the original may
  const failure = Testing.replace(Quote, wider);

  class Feed extends Frond.Node(
    {
      name: "Feed",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
      resultValidity: { policy: "manual" },
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const staticFeed = Frond.Node(
    {
      name: "StaticFeed",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
      refresh: Frond.Refresh(
        function* () {
          yield* Effect.void;
        },
        { timeout: "unbounded" }
      ),
    }
  );
  // @ts-expect-error the fake can be marked stale where the original can
  const policy = Testing.replace(Feed, staticFeed);

  class Booth extends Frond.Node(
    {
      name: "Booth",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {
    seats(): number {
      return this.result * 2;
    }
  }
  class FakeBooth extends Frond.Node(
    {
      name: "FakeBooth",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  // @ts-expect-error the fake's class declares the original's members
  const members = Testing.replace(Booth, FakeBooth);
  class FullBooth extends Frond.Node(
    {
      name: "FullBooth",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* Effect.succeed(1);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {
    seats(): number {
      return 4;
    }
  }
  const fullMembers = Testing.replace(Booth, FullBooth);

  class SureQuote extends Frond.Node(
    {
      name: "SureQuote",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<number, never>(1);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  class OfflineQuote extends Frond.Node(
    {
      name: "OfflineQuote",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<number>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<number, "offline">(1);
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  class TextQuote extends Frond.Node(
    {
      name: "TextQuote",
      key: Frond.Key.singleton(),
      result: Frond.Result.type<string>(),
    },
    {
      acquire: Frond.Acquire(
        function* () {
          return yield* mayFail<string, never>("1");
        },
        { timeout: "unbounded" }
      ),
    }
  ) {}
  const everyMember = (fake: typeof SureQuote | typeof OfflineQuote) =>
    Testing.replace(Quote, fake);
  const oneMember = (fake: typeof SureQuote | typeof TextQuote) =>
    // @ts-expect-error every member of a union of fakes fits the original
    Testing.replace(Quote, fake);
  const oneOriginal = (original: typeof Quote | typeof TextQuote) =>
    // @ts-expect-error the fake fits every member of a union of originals
    Testing.replace(original, SureQuote);
  return [
    everyMember(SureQuote),
    oneMember(SureQuote),
    oneOriginal(Quote),
    members,
    fullMembers,
    narrower,
    result,
    operations,
    key,
    refresh,
    params,
    narrowerValue,
    extra,
    failure,
    policy,
  ];
};
