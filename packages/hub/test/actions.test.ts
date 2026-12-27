// The hub's write tools, through a follower of a hub, on a runtime attached in this process: each
// acts through the instance's handle, answers how the action ended and where to read from, and is
// refused when the app did not offer the node's class or the action does not fit the node.
import { afterEach, describe, expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing, type TestRuntime } from "@frondruntime/core/testing";
import {
  type AnyNodeClass,
  type AnyWorkflow,
  ATTACH_DEVTOOLS_REMOVE_IN_PRODUCTION_OR_YOU_WILL_BE_FIRED as attachDevtools,
} from "@frondruntime/devtools";
import { Deferred, Effect, Schema } from "effect";
import {
  type Answer,
  eventually,
  failureOf,
  followerOf,
  openFake,
  run,
  startHub,
  successOf,
  type TestClient,
} from "./hubTestFixtures";

const counts = { acquires: 0, refreshes: 0 };

/** Waits until the hub lists `runtime` as attached. */
const untilAttached = (client: TestClient, runtime: string) =>
  eventually(
    async () =>
      (
        successOf(await client.call("list_runtimes"))["runtimes"] as ReadonlyArray<{
          readonly runtime: string;
          readonly attached: boolean;
        }>
      ).find((each) => each.runtime === runtime),
    (summary) => summary?.attached === true
  );

class Desk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ seats: number; refreshed: number }>(),
    resultValidity: { policy: "manual" },
  },
  {
    acquire: Frond.Acquire(
      function* () {
        counts.acquires += 1;
        return yield* Effect.succeed({ seats: 4, refreshed: 0 });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      book: Frond.Operation(
        function* (_ctx, seats: number) {
          if (seats > 4) {
            return yield* Effect.die(new Error("not enough seats"));
          }
          return yield* Effect.succeed({ booked: seats });
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
    refresh: Frond.Refresh(
      function* (ctx) {
        counts.refreshes += 1;
        ctx.result.refreshed = counts.refreshes;
        yield* Effect.void;
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Lamp extends Frond.Node(
  {
    name: "Lamp",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("on");
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// Its first attempt dies under the read that started it. A later attempt holds until `stop`: one
// that died with no reader would be logged, and the test runtime's `stop` dies with what it logs.
let tillAttempts = 0;

class Till extends Frond.Node(
  {
    name: "Till",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<never>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        tillAttempts += 1;
        return tillAttempts === 1
          ? yield* Effect.die(new Error("drawer jammed"))
          : yield* Effect.never;
      },
      { timeout: "unbounded" }
    ),
  }
) {}

class Seat extends Frond.Node(
  {
    name: "Seat",
    key: Frond.Key.structure<{ readonly row: string; readonly number: number }>(),
    result: Frond.Result.type<{ seat: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ seat: `${ctx.key.row}${ctx.key.number}` });
      },
      { timeout: "unbounded" }
    ),
    operations: {
      label: Frond.Operation(
        function* (ctx, prefix: string) {
          return yield* Effect.succeed(`${prefix} ${ctx.key.row}${ctx.key.number}`);
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

// A second class that declares Desk's name: a runtime names one of them, but a hub may offer both.
class OtherDesk extends Frond.Node(
  {
    name: "Desk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("other");
      },
      { timeout: "unbounded" }
    ),
  }
) {}

// An operation that waits for the test to open its gate, counting each pass that got through.
const gate = { open: Deferred.makeUnsafe<void>(), passed: 0 };

class Turnstile extends Frond.Node(
  {
    name: "Turnstile",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("closed");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      pass: Frond.Operation(
        function* () {
          yield* Deferred.await(gate.open);
          gate.passed += 1;
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

// An operation whose input arrives as JSON text for its count, which the hub decodes to a number.
class Kiosk extends Frond.Node(
  {
    name: "Kiosk",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<string>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        return yield* Effect.succeed("open");
      },
      { timeout: "unbounded" }
    ),
    operations: {
      order: Frond.Operation(
        function* (_ctx, order: { readonly count: number }) {
          return yield* Effect.succeed({ doubled: order.count * 2 });
        },
        {
          timeout: "unbounded",
          admission: "queue",
          input: Schema.Struct({ count: Schema.NumberFromString }),
        }
      ),
    },
  }
) {}

// A workflow that waits for the test to open its gate, counting each run that started.
const runs = { started: 0, open: Deferred.makeUnsafe<void>() };

const signOut = Frond.Workflow.define({
  name: "signOut",
  input: Schema.Struct({ reason: Schema.String }),
  program: (_runtime, input) =>
    Effect.gen(function* () {
      runs.started += 1;
      yield* Deferred.await(runs.open);
      return `signed out: ${input.reason}`;
    }),
  recover: () => Effect.void,
});

// A second workflow that declares signOut's name, which the hub cannot tell apart from it.
const otherSignOut = Frond.Workflow.define({
  name: "signOut",
  program: () => Effect.succeed("other"),
  recover: () => Effect.void,
});

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  gate.open = Deferred.makeUnsafe<void>();
  gate.passed = 0;
  runs.started = 0;
  runs.open = Deferred.makeUnsafe<void>();
  counts.acquires = 0;
  counts.refreshes = 0;
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** A hub, a follower of it, and a runtime attached to it offering `nodes`. */
const attachedWith = async (
  nodes?: ReadonlyArray<AnyNodeClass>,
  workflows?: ReadonlyArray<AnyWorkflow>
) => {
  const hub = await startHub();
  cleanups.push(hub.stop);
  const client = await followerOf(hub.readUrl);
  const runtime: TestRuntime = await run(Testing.start());
  cleanups.push(() => run(runtime.stop));
  const attachment = attachDevtools(runtime, {
    url: hub.attachUrl,
    name: "shop",
    realm: runtime.realm,
    reconnectDelay: "10 millis",
    ...(nodes === undefined && workflows === undefined
      ? {}
      : {
          actions: {
            ...(nodes === undefined ? {} : { nodes }),
            ...(workflows === undefined ? {} : { workflows }),
          },
        }),
  });
  cleanups.push(attachment.close);
  await eventually(
    async () => successOf(await client.call("list_runtimes"))["runtimes"],
    (runtimes) => Array.isArray(runtimes) && runtimes.length === 1
  );
  return { client, runtime, attachment, attachUrl: hub.attachUrl };
};

/** The `node` and `keyText` that name `node`'s instance, as read_state lists them. */
const aimOf = async (
  client: TestClient,
  node: string
): Promise<{ node: string; keyText: string }> => {
  const { instances } = successOf(await client.call("read_state", { runtime: "shop" })) as {
    instances: ReadonlyArray<{ node: string; keyText: string }>;
  };
  const found = instances.find((each) => each.node === node);
  if (found === undefined) {
    throw new Error(`no instance of ${node}`);
  }
  return { node: found.node, keyText: found.keyText };
};

const refusalOf = (answer: Answer): string => {
  if (answer.ok) {
    throw new Error(`the tool succeeded: ${JSON.stringify(answer.value)}`);
  }
  expect(answer.failure._tag).toBe("ActionRefused");
  return (answer.failure as unknown as { reason: string }).reason;
};

describe("the hub's write tools", () => {
  test("call_operation calls with the agent's input and answers the value and where to read", async () => {
    const { client, runtime } = await attachedWith([Desk]);
    await run(runtime.handle(Desk).read);
    const aim = await aimOf(client, "Desk");
    const answer = successOf(
      await client.call("call_operation", {
        runtime: "shop",
        runtimeId: runtime.id,
        ...aim,
        operation: "book",
        input: 2,
      })
    );
    expect(answer["outcome"]).toStrictEqual({ _tag: "Success", value: { booked: 2 } });
    const afterIndex = answer["afterIndex"] as number;
    const events = await eventually(
      async () =>
        successOf(await client.call("read_events", { runtime: "shop", afterIndex }))[
          "events"
        ] as ReadonlyArray<{ _tag: string; call?: string }>,
      (each) => each.some((event) => event._tag === "CallEnded")
    );
    expect(events.map((event) => event._tag)).toStrictEqual(["CallStarted", "CallEnded"]);
  });

  test("call_operation answers a failure with its report's id", async () => {
    const { client, runtime } = await attachedWith([Desk]);
    await run(runtime.handle(Desk).read);
    const aim = await aimOf(client, "Desk");
    const answer = successOf(
      await client.call("call_operation", {
        runtime: "shop",
        runtimeId: runtime.id,
        ...aim,
        operation: "book",
        input: 9,
      })
    );
    const outcome = answer["outcome"] as { _tag: string; report: string | null };
    expect(outcome._tag).toBe("Failure");
    expect(outcome.report).toStartWith(`${runtime.id}:`);
    expect(JSON.stringify(outcome)).toContain("not enough seats");
  });

  test("evict, refresh and invalidate act through the handle", async () => {
    const { client, runtime } = await attachedWith([Desk]);
    const desk = runtime.handle(Desk);
    await run(desk.read);
    const aim = await aimOf(client, "Desk");

    const refreshed = successOf(
      await client.call("refresh", { runtime: "shop", runtimeId: runtime.id, ...aim })
    );
    expect(refreshed["outcome"]).toStrictEqual({ _tag: "Success", value: null });
    expect(counts.refreshes).toBe(1);

    const marked = successOf(
      await client.call("invalidate", { runtime: "shop", runtimeId: runtime.id, ...aim })
    );
    expect(marked["outcome"]).toStrictEqual({ _tag: "Done" });
    expect(runtime.inspect()[0]?.validity._tag).toBe("Stale");
    // The transition reaches the hub's log as an event, naming what moved it.
    const changed = await eventually(
      async () =>
        successOf(await client.call("read_events", { runtime: "shop" }))[
          "events"
        ] as ReadonlyArray<{
          _tag: string;
          validity?: string;
          by?: string;
        }>,
      (each) => each.some((event) => event._tag === "ValidityChanged")
    );
    expect(changed.filter((event) => event._tag === "ValidityChanged")).toMatchObject([
      { validity: "Stale", by: "invalidate", node: "Desk" },
    ]);

    const evicted = successOf(
      await client.call("evict", { runtime: "shop", runtimeId: runtime.id, ...aim })
    );
    expect(evicted["outcome"]).toStrictEqual({ _tag: "Done" });
    await run(desk.read);
    expect(counts.acquires).toBe(2);
  });

  test("acts on the keyed instance the hub read, and on no other key's", async () => {
    const { client, runtime } = await attachedWith([Seat]);
    const front = runtime.handle(Seat, { row: "A", number: 1 });
    const back = runtime.handle(Seat, { row: "B", number: 7 });
    await run(front.read);
    await run(back.read);
    const { instances } = successOf(await client.call("read_state", { runtime: "shop" })) as {
      instances: ReadonlyArray<{
        node: string;
        keyText: string;
        key: { row: string; number: number };
      }>;
    };
    const aimAt = (row: string, number: number) => {
      const found = instances.find((each) => each.key.row === row && each.key.number === number);
      if (found === undefined) {
        throw new Error(`no seat ${row}${number}`);
      }
      return { node: found.node, keyText: found.keyText };
    };
    const backAim = aimAt("B", 7);
    const frontAim = aimAt("A", 1);

    const called = successOf(
      await client.call("call_operation", {
        runtime: "shop",
        runtimeId: runtime.id,
        ...backAim,
        operation: "label",
        input: "seat",
      })
    );
    expect(called["outcome"]).toStrictEqual({ _tag: "Success", value: "seat B7" });

    const evicted = successOf(
      await client.call("evict", { runtime: "shop", runtimeId: runtime.id, ...frontAim })
    );
    expect(evicted["outcome"]).toStrictEqual({ _tag: "Done" });
    const states = new Map(runtime.inspect().map((each) => [each.keyText, each.state]));
    expect(states.get(backAim.keyText)).toBe("Ready");
    expect(states.get(frontAim.keyText)).not.toBe("Ready");
    expect(runtime.handle(Seat, { row: "B", number: 7 })).toBe(back);
  });

  test("a runtime that replaced one under the same name keeps the cursor and refuses old aims", async () => {
    const { client, runtime, attachment: first, attachUrl } = await attachedWith([Desk]);
    await run(runtime.handle(Desk).read);
    await run(runtime.handle(Desk).operations.book(1));
    const cursor = await eventually(
      async () => successOf(await client.call("read_events", { runtime: "shop" })),
      (read) =>
        (read["events"] as ReadonlyArray<{ _tag: string }>).some(
          (event) => event._tag === "CallEnded"
        )
    );
    const oldAim = await aimOf(client, "Desk");
    await first.close();
    await eventually(
      async () => successOf(await client.call("list_runtimes"))["runtimes"],
      (runtimes) => (runtimes as ReadonlyArray<{ attached: boolean }>)[0]?.attached === false
    );
    const replacement: TestRuntime = await run(Testing.start());
    cleanups.push(() => run(replacement.stop));
    const attachment = attachDevtools(replacement, {
      url: attachUrl,
      name: "shop",
      realm: replacement.realm,
      reconnectDelay: "10 millis",
      actions: { nodes: [Desk] },
    });
    cleanups.push(attachment.close);
    await eventually(
      async () => successOf(await client.call("list_runtimes"))["runtimes"],
      (runtimes) =>
        Array.isArray(runtimes) &&
        (runtimes as ReadonlyArray<{ runtimeId: string }>)[0]?.runtimeId === replacement.id
    );
    await run(replacement.handle(Desk).read);

    // The new runtime numbers its events from 1 again; the cursor still finds them.
    const since = await eventually(
      async () =>
        successOf(
          await client.call("read_events", {
            runtime: "shop",
            afterIndex: cursor["lastIndex"] as number,
          })
        )["events"] as ReadonlyArray<{ _tag: string }>,
      (events) => events.some((event) => event._tag === "AcquireEnded")
    );
    expect(since.length).toBeGreaterThan(0);
    // An instance read from the old runtime is another instance in the new one.
    expect(
      refusalOf(
        await client.call("evict", {
          runtime: "shop",
          runtimeId: runtime.id,
          ...oldAim,
        })
      )
    ).toBe("RuntimeReplaced");
    const aim = await aimOf(client, "Desk");
    const answer = successOf(
      await client.call("call_operation", {
        runtime: "shop",
        runtimeId: replacement.id,
        ...aim,
        operation: "book",
        input: 1,
      })
    );
    expect(answer["outcome"]).toStrictEqual({ _tag: "Success", value: { booked: 1 } });
  });

  test("an action outlives its answer timeout and runs once", async () => {
    const hub = await startHub({ answerTimeout: "50 millis" });
    cleanups.push(hub.stop);
    const client = await followerOf(hub.readUrl);
    const runtime: TestRuntime = await run(Testing.start());
    cleanups.push(() => run(runtime.stop));
    const attachment = attachDevtools(runtime, {
      url: hub.attachUrl,
      name: "shop",
      realm: runtime.realm,
      reconnectDelay: "10 millis",
      actions: { nodes: [Turnstile] },
    });
    cleanups.push(attachment.close);
    await run(runtime.handle(Turnstile).read);
    const aim = await eventually(
      () => aimOf(client, "Turnstile").catch(() => undefined),
      (found) => found !== undefined
    );
    const called = await client.call("call_operation", {
      runtime: "shop",
      runtimeId: runtime.id,
      ...aim,
      operation: "pass",
    });
    expect(failureOf(called)).toBe("AnswerTimedOut");
    expect(runtime.inspect()[0]?.call).toBe("pass");
    await run(Deferred.succeed(gate.open, undefined));
    await eventually(
      async () => runtime.inspect()[0]?.call,
      (call) => call === undefined
    );
    expect(gate.passed).toBe(1);
  });

  test("an action outlives its hub's stop and runs once", async () => {
    const hub = await startHub();
    const client = await followerOf(hub.readUrl);
    const runtime: TestRuntime = await run(Testing.start());
    cleanups.push(() => run(runtime.stop));
    const attachment = attachDevtools(runtime, {
      url: hub.attachUrl,
      name: "shop",
      realm: runtime.realm,
      reconnectDelay: "10 millis",
      actions: { nodes: [Turnstile] },
    });
    cleanups.push(attachment.close);
    await run(runtime.handle(Turnstile).read);
    const aim = await eventually(
      () => aimOf(client, "Turnstile").catch(() => undefined),
      (found) => found !== undefined
    );
    const called = client.call("call_operation", {
      runtime: "shop",
      runtimeId: runtime.id,
      ...aim,
      operation: "pass",
    });
    await eventually(
      async () => runtime.inspect()[0]?.call,
      (call) => call === "pass"
    );
    await hub.stop();
    await called;
    await run(Deferred.succeed(gate.open, undefined));
    await eventually(
      async () => runtime.inspect()[0]?.call,
      (call) => call === undefined
    );
    expect(gate.passed).toBe(1);
  });

  test("retry starts a new attempt of a failed node", async () => {
    const { client, runtime } = await attachedWith([Till]);
    await run(Effect.exit(runtime.handle(Till).read));
    const aim = await aimOf(client, "Till");
    const answer = successOf(
      await client.call("retry", { runtime: "shop", runtimeId: runtime.id, ...aim })
    );
    expect(answer["outcome"]).toStrictEqual({ _tag: "Done" });
    const again = await run(
      runtime.awaitEvent((event) => event._tag === "AcquireStarted" && event.job > 1)
    );
    expect(again).toMatchObject(aim);
  });

  test("refuses when the app offered nothing, another node, or the action does not fit", async () => {
    const off = await attachedWith();
    await run(off.runtime.handle(Lamp).read);
    const lamp = await aimOf(off.client, "Lamp");
    expect(
      refusalOf(
        await off.client.call("evict", {
          runtime: "shop",
          runtimeId: off.runtime.id,
          ...lamp,
        })
      )
    ).toBe("ActionsOff");

    const on = await attachedWith([Desk]);
    await run(on.runtime.handle(Lamp).read);
    await run(on.runtime.handle(Desk).read);
    const other = await aimOf(on.client, "Lamp");
    const desk = await aimOf(on.client, "Desk");
    expect(
      refusalOf(
        await on.client.call("evict", {
          runtime: "shop",
          runtimeId: on.runtime.id,
          ...other,
        })
      )
    ).toBe("NodeNotOffered");
    expect(
      refusalOf(
        await on.client.call("retry", {
          runtime: "shop",
          runtimeId: on.runtime.id,
          node: "Desk",
          keyText: '{"id":"missing"}',
        })
      )
    ).toBe("InstanceNotFound");
    expect(
      refusalOf(
        await on.client.call("call_operation", {
          runtime: "shop",
          runtimeId: on.runtime.id,
          ...desk,
          operation: "sell",
        })
      )
    ).toBe("OperationNotFound");
    expect(successOf(await on.client.call("list_runtimes"))["runtimes"]).toMatchObject([
      { runtime: "shop", actions: ["Desk"] },
    ]);
  });

  test("acts on the class that made the instance, not on an offered class of its name", async () => {
    const { client, runtime } = await attachedWith([Desk]);
    await run(runtime.handle(OtherDesk).read);
    const other = await aimOf(client, "Desk");
    expect(
      refusalOf(await client.call("evict", { runtime: "shop", runtimeId: runtime.id, ...other }))
    ).toBe("NodeNotOffered");
    expect(counts.acquires).toBe(0);

    const both = await attachedWith([Desk, OtherDesk]);
    await run(both.runtime.handle(OtherDesk).read);
    const otherAim = await aimOf(both.client, "Desk");
    const called = await both.client.call("call_operation", {
      runtime: "shop",
      runtimeId: both.runtime.id,
      ...otherAim,
      operation: "book",
      input: 1,
    });
    expect(refusalOf(called)).toBe("OperationNotFound");
  });

  test("refuses invalidate on a static node and refresh on a node without one", async () => {
    const { client, runtime } = await attachedWith([Lamp]);
    await run(runtime.handle(Lamp).read);
    const aim = await aimOf(client, "Lamp");
    expect(
      refusalOf(await client.call("invalidate", { runtime: "shop", runtimeId: runtime.id, ...aim }))
    ).toBe("StaticValidity");
    expect(
      refusalOf(await client.call("refresh", { runtime: "shop", runtimeId: runtime.id, ...aim }))
    ).toBe("NoRefresh");
    expect(
      failureOf(await client.call("evict", { runtime: "gone", runtimeId: runtime.id, ...aim }))
    ).toBe("RuntimeNotFound");
  });

  test("refuses a posted action that carries an Origin, as from a web page", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    const response = await fetch(`${hub.base}/act`, {
      method: "POST",
      headers: { origin: "http://127.0.0.1:3000", "content-type": "application/json" },
      body: JSON.stringify({
        runtime: "shop",
        action: { _tag: "Evict", node: "Desk", keyText: "" },
      }),
    });
    expect(response.status).toBe(403);
  });
});

describe("the hub's catalog tools", () => {
  test("list_actions shows each offered operation's and workflow's input as JSON Schema", async () => {
    const { client } = await attachedWith([Desk, Kiosk], [signOut]);
    const catalog = successOf(await client.call("list_actions", { runtime: "shop" }));
    expect(catalog).toMatchObject({
      nodes: [
        { name: "Desk", operations: [{ name: "book", input: "unknown" }] },
        {
          name: "Kiosk",
          operations: [
            {
              name: "order",
              input: {
                dialect: "draft-2020-12",
                schema: { type: "object", properties: { count: { type: "string" } } },
              },
            },
          ],
        },
      ],
      workflows: [
        {
          name: "signOut",
          input: {
            dialect: "draft-2020-12",
            schema: { type: "object", properties: { reason: { type: "string" } } },
          },
        },
      ],
    });
  });

  test("open_node makes and reads an offered instance at a key given as JSON", async () => {
    const { client, runtime } = await attachedWith([Seat, Lamp]);
    const seat = successOf(
      await client.call("open_node", {
        runtime: "shop",
        runtimeId: runtime.id,
        node: "Seat",
        key: { row: "B", number: 3 },
      })
    );
    expect(seat["outcome"]).toStrictEqual({
      _tag: "Success",
      value: { keyText: '{"number":3,"row":"B"}', result: { seat: "B3" } },
    });
    const lamp = successOf(
      await client.call("open_node", { runtime: "shop", runtimeId: runtime.id, node: "Lamp" })
    );
    expect(lamp["outcome"]).toStrictEqual({
      _tag: "Success",
      value: { keyText: "", result: "on" },
    });
    // The instance it opened is the one the runtime lists, at the key text it answered.
    expect(await aimOf(client, "Seat")).toStrictEqual({
      node: "Seat",
      keyText: '{"number":3,"row":"B"}',
    });
    // A key that is not plain data fails as any caller's would, without opening anything.
    const bad = successOf(
      await client.call("open_node", {
        runtime: "shop",
        runtimeId: runtime.id,
        node: "Lamp",
        key: { extra: true },
      })
    );
    expect(bad["outcome"]).toMatchObject({ _tag: "Failure" });
    expect(
      refusalOf(
        await client.call("open_node", { runtime: "shop", runtimeId: runtime.id, node: "Desk" })
      )
    ).toBe("NodeNotOffered");
  });

  test("open_node refuses a name that two offered classes declare", async () => {
    const { client, runtime } = await attachedWith([Desk, OtherDesk]);
    expect(
      refusalOf(
        await client.call("open_node", { runtime: "shop", runtimeId: runtime.id, node: "Desk" })
      )
    ).toBe("AmbiguousName");
    expect(counts.acquires).toBe(0);
  });

  test("call_operation decodes its input with the operation's schema and refuses a mismatch", async () => {
    const { client, runtime } = await attachedWith([Kiosk]);
    await run(runtime.handle(Kiosk).read);
    const aim = await aimOf(client, "Kiosk");
    const answer = successOf(
      await client.call("call_operation", {
        runtime: "shop",
        runtimeId: runtime.id,
        ...aim,
        operation: "order",
        input: { count: "21" },
      })
    );
    expect(answer["outcome"]).toStrictEqual({ _tag: "Success", value: { doubled: 42 } });
    const refused = await client.call("call_operation", {
      runtime: "shop",
      runtimeId: runtime.id,
      ...aim,
      operation: "order",
      input: { count: 21 },
    });
    expect(refusalOf(refused)).toBe("InputRefused");
  });

  test("run_workflow decodes its input, runs it, and joins a run of equal input", async () => {
    const { client, runtime } = await attachedWith([], [signOut]);
    const call = () =>
      client.call("run_workflow", {
        runtime: "shop",
        runtimeId: runtime.id,
        workflow: "signOut",
        input: { reason: "idle" },
      });
    const first = call();
    const second = call();
    await eventually(
      async () => runs.started,
      (started) => started === 1
    );
    await run(Deferred.succeed(runs.open, undefined));
    for (const answer of await Promise.all([first, second])) {
      expect(successOf(answer)["outcome"]).toStrictEqual({
        _tag: "Success",
        value: "signed out: idle",
      });
    }
    expect(runs.started).toBe(1);
    expect(
      refusalOf(
        await client.call("run_workflow", {
          runtime: "shop",
          runtimeId: runtime.id,
          workflow: "signOut",
          input: { reason: 7 },
        })
      )
    ).toBe("InputRefused");
    expect(
      refusalOf(
        await client.call("run_workflow", {
          runtime: "shop",
          runtimeId: runtime.id,
          workflow: "signIn",
        })
      )
    ).toBe("WorkflowNotOffered");
  });

  test("run_workflow refuses a name that two offered workflows declare", async () => {
    const { client, runtime } = await attachedWith([], [signOut, otherSignOut]);
    expect(
      refusalOf(
        await client.call("run_workflow", {
          runtime: "shop",
          runtimeId: runtime.id,
          workflow: "signOut",
          input: { reason: "idle" },
        })
      )
    ).toBe("AmbiguousName");
    expect(runs.started).toBe(0);
  });

  test("refuses open_node and run_workflow toward an attachment that sent no catalog", async () => {
    const hub = await startHub();
    cleanups.push(hub.stop);
    const client = await followerOf(hub.readUrl);
    const fake = await openFake(hub.attachUrl);
    cleanups.push(fake.close);
    fake.send({
      _tag: "Hello",
      version: 2,
      name: "old",
      runtimeId: "runtime_1_000000",
      values: "full",
      actions: ["Desk"],
    });
    await untilAttached(client, "old");
    for (const [tool, input] of [
      ["open_node", { node: "Desk" }],
      ["run_workflow", { workflow: "signOut" }],
    ] as const) {
      const answer = await client.call(tool, {
        runtime: "old",
        runtimeId: "runtime_1_000000",
        ...input,
      });
      expect(refusalOf(answer)).toBe("ActionUnsupported");
    }
    expect(failureOf(await client.call("list_actions", { runtime: "old" }))).toBe("CatalogNotSent");
  });
});
