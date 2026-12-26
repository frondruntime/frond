// What the compiler prints for a mistake around a body's own class or a declaration's key
// function. Compiles `compile-errors/self.fixture.ts` and reads each message.
import { expect, test } from "bun:test";
import { compiled, lineOf } from "./compileErrors";

test("each mistake is one error at its own line, naming what to write", async () => {
  const { source, byLine } = await compiled("self.fixture.ts", "tsconfig.self.json");
  expect(byLine.size).toBe(10);

  expect(byLine.get(lineOf(source, "context.self<Room>().nope"))).toBe(
    "Property 'nope' does not exist on type 'Room'."
  );
  // A class of another shape, and a type that is not a node class at all, fail the constraint
  // that makes TypeScript finish the class before a body reads its members. TypeScript 7 words the
  // second as the node members the type lacks.
  expect(byLine.get(lineOf(source, "context.self<Lobby>()"))).toStartWith(
    "Type 'Lobby' does not satisfy the constraint 'NodeBase<"
  );
  expect(byLine.get(lineOf(source, "context.self<{ readonly realm: Realm }>()"))).toStartWith(
    "Type '{ readonly realm: Realm; }' is missing the following properties from type 'NodeBase<"
  );
  expect(byLine.get(lineOf(source, "dependencies: () =>"))).toContain(
    "Property '\"frond: declare dependencies with Frond.Dependencies((key) => ...)\"' is missing"
  );
  expect(byLine.get(lineOf(source, "params: () =>"))).toContain(
    "Property '\"frond: declare params with Frond.Params((key) => ...)\"' is missing"
  );
  // A body made without its helper is refused at its own line, by a member naming the helper.
  expect(byLine.get(lineOf(source, "refresh: () => 42"))).toContain(
    "Property '\"frond: declare a refresh with Frond.Refresh(body, { timeout })\"' is missing"
  );
  expect(byLine.get(lineOf(source, "live: () => Effect.fail"))).toContain(
    "Property '\"frond: declare a live body with Frond.Live(body)\"' is missing"
  );
  expect(byLine.get(lineOf(source, "bare: Object.assign"))).toContain(
    "Property '\"frond: declare an operation with Frond.Operation(body, { admission, timeout })\"' " +
      "is missing"
  );
  expect(byLine.get(lineOf(source, "runtime.handle(WrongBodies)"))).toContain(
    "Property 'needsService' is incompatible with index signature.\n" +
      "Type '\"frond: an operation body is a generator that yields Effects needing only Scope and Journal\"'"
  );
  expect(byLine.get(lineOf(source, "runtime.handle(FailingLive)"))).toContain(
    "Type '\"frond: a live body yields only Effects that cannot fail and need only Scope or the " +
      "realm\"' is not assignable to type 'true'."
  );
}, 60_000);
