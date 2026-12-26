import { describe, expect, test } from "bun:test";
import { Box, Computed, Model, Realm } from "@frondruntime/sorus-effect";
import { Context, Effect, Schema } from "effect";
import { Frond } from "../../src/index";
import { readyResult } from "../readyResult";
import { host, run } from "./runtimeTestFixtures";

interface Format {
  readonly line: (at: number) => string;
}

class Formats extends Context.Service<Formats, Format>()("test/Formats") {}

class Line extends Model.Schema<Line>("Line")({
  at: Schema.Number,
  formats: Model.context(Formats),
}) {
  readonly $text = Computed.make(this.realm, () => this.formats.line(this.at));
}

describe("a model built with a dependency as its context", () => {
  test("goes with its owner when the dependency is evicted and made again", async () => {
    const { realm, runtime, failures } = host();
    let made = 0;
    class Locale extends Frond.Node(
      {
        name: "Locale",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<Format>(),
      },
      {
        acquire: Frond.Acquire(
          function* () {
            made += 1;
            const generation = made;
            return yield* Effect.succeed({ line: (at: number) => `${generation}:${at}` });
          },
          { timeout: "unbounded" }
        ),
      }
    ) {}
    class Feed extends Frond.Node(
      {
        name: "Feed",
        key: Frond.Key.singleton(),
        result: Frond.Result.type<{ first: Line; $added: Box<Line | undefined> }>(),
        dependencies: Frond.Dependencies(() => ({ locale: Frond.Dependency.on(Locale) })),
      },
      {
        acquire: Frond.Acquire(
          function* (ctx) {
            const context = Context.make(Formats, ctx.dependencies.locale.result);
            return yield* Effect.succeed({
              first: Model.decode(ctx.realm, Line, context)({ at: 1 }),
              $added: Box.make<Line | undefined>(ctx.realm, undefined),
            });
          },
          { timeout: "unbounded" }
        ),
        operations: {
          add: Frond.Operation(
            function* (ctx, at: number) {
              return yield* Frond.Journal.stage((stage) =>
                Effect.gen(function* () {
                  const context = Context.make(Formats, ctx.dependencies.locale.result);
                  const line = Model.decode(ctx.realm, Line, context)({ at });
                  yield* Frond.Journal.update(stage, (_read, write) =>
                    write(ctx.result.$added, line)
                  );
                  yield* Effect.void;
                })
              );
            },
            { timeout: "unbounded", admission: "queue" }
          ),
        },
      }
    ) {}
    const locale = runtime.handle(Locale);
    const feed = runtime.handle(Feed);
    const textOf = (line: Line) => Realm.untracked(realm, (read) => read(line.$text));
    const addedOf = (result: { readonly $added: Box<Line | undefined> }) =>
      Realm.untracked(realm, (read) => read(result.$added));

    await run(feed.operations.add(2));
    const before = await run(feed.read);
    const oldLocale = (await run(locale.read)).result;
    expect(before.result.first.formats).toBe(oldLocale);
    expect(addedOf(before.result)?.formats).toBe(oldLocale);

    await run(locale.evict);
    // The owner ended with its dependency: nothing is live that holds its models.
    expect(readyResult(Realm.untracked(realm, (read) => read(feed.state)))._tag).toBe("Idle");

    const after = await run(feed.read);
    const newLocale = (await run(locale.read)).result;
    expect(newLocale).not.toBe(oldLocale);
    expect(after).not.toBe(before);
    expect(after.result.first).not.toBe(before.result.first);
    expect(after.result.first.formats).toBe(newLocale);
    expect(textOf(after.result.first)).toBe("2:1");
    expect(addedOf(after.result)).toBeUndefined();

    await run(feed.operations.add(3));
    expect(addedOf(after.result)?.formats).toBe(newLocale);
    expect(failures).toEqual([]);
    await run(runtime.stop);
  });
});
