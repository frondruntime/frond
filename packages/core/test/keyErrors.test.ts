// What the compiler refuses where a key is given: a key with a field its node's key type does not
// declare, from a literal, a variable, a spread, a nested object, a union member or a dependency,
// beside every exact form it accepts. Compiles `compile-errors/key.fixture.ts`.
import { expect, test } from "bun:test";
import { compiled } from "./compileErrors";

test("a key with a field its type does not declare is refused where it is given", async () => {
  const { source, byLine } = await compiled("key.fixture.ts", "tsconfig.key.json");
  const lines = source.split("\n");
  // Each refused call is marked; every other line, each accepted call among them, compiles.
  const marked = lines.flatMap((line, index) => (line.includes("// MARK") ? [index + 1] : []));
  expect([...byLine.keys()].sort((a, b) => a - b)).toEqual(marked);
  // A field the key does not declare is named on the error's last line.
  const extra = marked.filter(
    (line) => !/wrong type|left out|singleton with key|never key/.test(lines[line - 1] ?? "")
  );
  for (const line of extra) {
    const error = byLine.get(line) ?? "";
    // A union given as the key is refused through its wide member, deeper in the message.
    if (/union/.test(lines[line - 1] ?? "")) {
      expect(error).toContain("NotAFieldOfTheKey");
    } else {
      expect(error.split("\n").at(-1)).toEndWith("is not assignable to type 'NotAFieldOfTheKey'.");
    }
  }
  expect(byLine.get(lines.findIndex((line) => line.includes("MARK never key")) + 1)).toBe(
    "Expected 1 arguments, but got 0."
  );
}, 60_000);
