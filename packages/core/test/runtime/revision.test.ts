import { describe, expect, test } from "bun:test";
import { Box, type Computed, Realm } from "@frondruntime/sorus-effect";
import { Effect, Exit } from "effect";
import { Frond } from "../../src/index";
import { host, run } from "./runtimeTestFixtures";

const peek = <V>(realm: Realm, value: Computed<V>): V =>
  Realm.untracked(realm, (read) => read(value));

class Draft extends Frond.Node(
  {
    name: "Draft",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ text: Box<string> }>(),
    params: Frond.Params(() => ({ page: 1 })),
  },
  {
    acquire: Frond.Acquire(
      function* (ctx) {
        return yield* Effect.succeed({ text: Box.make(ctx.realm, "") });
      },
      { timeout: "unbounded" }
    ),
    refresh: Frond.Refresh(
      function* (ctx) {
        if (ctx.params.page < 0) {
          return yield* Effect.fail("no page" as const);
        }
      },
      { timeout: "unbounded" }
    ),
    operations: {
      // Two sections, each its own stage: each one that lands moves the revision.
      save: Frond.Operation(
        function* (ctx, text: string) {
          for (const part of [text, `${text}!`]) {
            yield* Frond.Journal.stage((stage) =>
              Frond.Journal.update(stage, (_read, write) => write(ctx.result.text, part))
            );
          }
          return ctx.revision;
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      // A stage whose section fails is dropped, and moves nothing.
      fail: Frond.Operation(
        function* (ctx) {
          return yield* Frond.Journal.stage((stage) =>
            Effect.gen(function* () {
              yield* Frond.Journal.update(stage, (_read, write) => write(ctx.result.text, "lost"));
              return yield* Effect.fail("refused" as const);
            })
          );
        },
        { timeout: "unbounded", admission: "queue" }
      ),
      // What a draft does: refuse a submit made against a revision the node has moved past.
      submit: Frond.Operation(
        function* (ctx, seen: number) {
          if (ctx.revision !== seen) {
            return yield* Effect.fail("conflict" as const);
          }
          return ctx.revision;
        },
        { timeout: "unbounded", admission: "queue" }
      ),
    },
  }
) {}

describe("revision", () => {
  test("counts the acquire, each refresh that lands, and each Journal stage that lands", async () => {
    const { realm, runtime } = host();
    const draft = runtime.handle(Draft);
    const revision = () => peek(realm, draft.revision);
    expect(revision()).toBe(0);

    const value = await run(draft.read);
    expect(revision()).toBe(1);

    await run(draft.refresh({ page: 2 }));
    expect(revision()).toBe(2);

    // The body reads the revision as it starts; each of its two stages moves it.
    expect(await run(draft.operations.save("a"))).toBe(2);
    expect(revision()).toBe(4);

    // A refresh that fails, a stage that is dropped, a call that stages nothing, and a direct
    // Sorus write move nothing.
    await run(Effect.exit(draft.refresh({ page: -1 })));
    await run(Effect.exit(draft.operations.fail()));
    expect(await run(draft.operations.submit(4))).toBe(4);
    Realm.update(realm, (_read, write) => write(value.result.text, "direct"));
    expect(revision()).toBe(4);
  });

  test("lets a body refuse work made against a revision the node has moved past", async () => {
    const { realm, runtime } = host();
    const draft = runtime.handle(Draft);
    await run(draft.read);
    const seen = peek(realm, draft.revision);
    await run(draft.operations.save("b"));
    const exit = await run(Effect.exit(draft.operations.submit(seen)));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await run(draft.operations.submit(peek(realm, draft.revision)))).toBe(seen + 2);
  });

  test("keeps counting across an evict, so a revision is never read twice for one handle", async () => {
    const { realm, runtime } = host();
    const draft = runtime.handle(Draft);
    await run(draft.read);
    await run(draft.evict);
    await run(draft.read);
    expect(peek(realm, draft.revision)).toBe(2);
  });
});

// Type contracts.
export const contracts = (runtime: Frond.Runtime) => {
  const revision: Computed<number> = runtime.handle(Draft).revision;
  return revision;
};

// Only an operation is handed a revision: a refresh or live body has none to compare.
export const bodiesWithoutRevision = (
  refresh: Frond.RefreshContext<{ text: Box<string> }>,
  live: Frond.LiveContext<{ text: Box<string> }>
) => {
  // @ts-expect-error a refresh body reads no revision
  const fromRefresh: number = refresh.revision;
  // @ts-expect-error a live body reads no revision
  const fromLive: number = live.revision;
  return [fromRefresh, fromLive];
};
