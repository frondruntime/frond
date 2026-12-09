// What the compiler prints for a dependency mistake: the dependency named by its class, not by the
// eight types the class carries. Compiles `compile-errors/dependencies.fixture.ts`, which the
// package's typecheck leaves out, and reads each message.
import { expect, test } from "bun:test";
import { compiled, lineOf } from "./compileErrors";

test("a dependency mistake prints each dependency as KeyedDependency<typeof Node>", async () => {
  const { source, byLine: printed } = await compiled("dependencies.fixture.ts", "tsconfig.json");
  expect(printed.size).toBe(3);

  expect(printed.get(lineOf(source, "context.dependencies.other"))).toBe(
    "Property 'other' does not exist on type " +
      "'DependencyViews<{ room: KeyedDependency<typeof Room>; }>'."
  );
  expect(printed.get(lineOf(source, "context.dependencies.rooms"))).toBe(
    "Property 'rooms' does not exist on type 'DependencyViews<{ transport: " +
      "KeyedDependency<typeof Transport>; room: KeyedDependency<typeof Room>; }>'. " +
      "Did you mean 'room'?"
  );
  const bare = printed.get(lineOf(source, "({ transport: Transport })"));
  expect(bare).toContain(
    "Type 'typeof Transport' is missing the following properties from type " +
      "'KeyedDependency<AnyNodeClass>': node, key"
  );
  expect(bare).not.toContain("unknown");
}, 60_000);
