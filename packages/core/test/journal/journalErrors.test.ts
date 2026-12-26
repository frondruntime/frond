// What the compiler prints for a journal mistake. Compiles `compile-errors/journal.fixture.ts` and
// reads each message.
import { expect, test } from "bun:test";
import { compiled, lineOf } from "../compileErrors";

const outsideStage =
  '"frond: Journal.write runs inside Journal.stage(section); wrap the write in a stage"';

test("a write outside a stage is refused where the node class is used, naming Journal.stage", async () => {
  const { source, byLine } = await compiled("journal.fixture.ts", "tsconfig.journal.json");
  const message = byLine.get(lineOf(source, "runtime.handle(Profile)")) ?? "";
  // A body that writes bare, and one that carries a write out of its stage, read the message.
  expect(message).toContain(`readonly bare: ${outsideStage}`);
  expect(message).toContain(`readonly leaked: ${outsideStage}`);
  // A body that needs some other service keeps the general message.
  expect(message).toContain(
    'readonly needsService: "frond: an operation body is a generator that yields Effects needing'
  );
});
