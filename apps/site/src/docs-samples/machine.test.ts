// Backs the `machine` region of machine.ts, printed by docs/public/work/recipes.md.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Machine } from "@frondruntime/sorus-machine";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { DeliverInvite, definition, Invite } from "./machine";

// #region check
test("every state of the invite is reachable, ends, and stops waiting on a crash", () => {
  expect(
    Machine.check(definition, { initial: "Idle", final: ["Sent"], crashed: { Sending: "Failed" } })
  ).toEqual({ unreachable: [], stuck: [], waitsForever: [] });
});
// #endregion

test("a send moves the node's machine, the runner replies, and a second send is refused", async () => {
  const gate = Effect.runSync(Deferred.make<string, Error>());
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(Effect.provideService(DeliverInvite, () => Deferred.await(gate)))
  );
  const invite = runtime.handle(Invite, { roomId: "general" });
  const { result: flow } = await Effect.runPromise(invite.read);
  const state = () => Realm.untracked(runtime.realm, (read) => read(flow.$state));

  expect(await Effect.runPromise(invite.operations.send())).toBe("Sending");
  expect(await Effect.runPromise(invite.operations.send())).toBe("Sending");
  expect(Realm.untracked(runtime.realm, (read) => read(flow.$last))).toMatchObject({
    kind: "reject",
    reason: "busy",
  });

  await Effect.runPromise(Deferred.succeed(gate, "INV-1"));
  await Effect.runPromise(Testing.settle(runtime));
  expect(state()).toEqual({ _tag: "Sent", code: "INV-1" });
});

test("evicting the node detaches the runner and interrupts the delivery in flight", async () => {
  let interrupted = false;
  const started = Effect.runSync(Deferred.make<void>());
  await using runtime = await Effect.runPromise(
    Testing.start().pipe(
      Effect.provideService(DeliverInvite, () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Effect.sync(() => (interrupted = true)))
        )
      )
    )
  );
  const invite = runtime.handle(Invite, { roomId: "general" });
  const { result: flow } = await Effect.runPromise(invite.read);
  await Effect.runPromise(invite.operations.send());
  await Effect.runPromise(Deferred.await(started));
  expect(Machine.attached(flow)).toBe(true);

  await Frond.runEffect(invite.evict);
  expect(interrupted).toBe(true);
  expect(Machine.attached(flow)).toBe(false);
  expect(flow.peek()._tag).toBe("Sending");
});

test("a delivery that stalls fails after its deadline, and the next send tries again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const runtime = yield* Testing.start();
      const invite = runtime.handle(Invite, { roomId: "general" });
      const { result: flow } = yield* invite.read;
      expect(yield* invite.operations.send()).toBe("Sending");

      yield* TestClock.adjust("30 seconds");
      yield* Testing.settle(runtime);
      expect(flow.peek()).toEqual({ _tag: "Idle", error: "timed out" });
      expect(yield* invite.operations.send()).toBe("Sending");
      yield* runtime.stop;
    }).pipe(
      Effect.provideService(DeliverInvite, () => Effect.never),
      Effect.provide(TestClock.layer())
    )
  ));
