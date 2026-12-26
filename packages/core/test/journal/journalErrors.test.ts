// What the compiler prints for a journal mistake. Compiles `compile-errors/journal.fixture.ts` and
// reads each message.
import { expect, test } from "bun:test";
import { compiled, lineOf } from "../compileErrors";

test("a write outside a stage is refused on its own line: no stage is in scope", async () => {
  const { source, byLine } = await compiled("journal.fixture.ts", "tsconfig.journal.json");
  const write = lineOf(source, "yield* Frond.Journal.update(stage,");
  expect(byLine.get(write)).toStartWith("Cannot find name 'stage'.");
  // A stage carried out of its section compiles: the runtime refuses its late write.
  const leaked = lineOf(source, "const later = yield* Frond.Journal.stage");
  for (const line of [leaked, leaked + 1, leaked + 2, leaked + 3]) {
    expect(byLine.get(line)).toBeUndefined();
  }
});

test("a body that needs a service Frond does not provide is refused where the node class is used", async () => {
  const { source, byLine } = await compiled("journal.fixture.ts", "tsconfig.journal.json");
  const message = byLine.get(lineOf(source, "runtime.handle(Profile)")) ?? "";
  expect(message).toContain(
    'readonly needsService: "frond: an operation body is a generator that yields Effects needing'
  );
  // The bodies with a journal mistake are refused on their own lines, not here.
  expect(message).toContain("readonly bare: true");
  expect(message).toContain("readonly leaked: true");
});
