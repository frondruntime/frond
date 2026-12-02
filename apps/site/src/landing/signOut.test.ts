/// <reference types="bun" />
// The test the landing page's tools section prints. It is a real test: the site's fixture run
// (`bun --conditions=source test apps/site/src/landing`) runs it beside `demoRuns.test.ts`.
import { expect, test } from "bun:test";
import { Frond } from "@frondruntime/core";
import { Testing } from "@frondruntime/core/testing";
import { Realm } from "@frondruntime/sorus";
import { Effect } from "effect";
import { memoryNames, Names } from "./clients";
import { Directory, Session, SignOut } from "./sections";

// #region test
test("signing out ends the directory", async () => {
  const account = { userId: "ann", token: Frond.Sensitive.seal("a-test-token") };
  await using runtime = await Effect.runPromise(
    Testing.start({ replace: [Testing.ready(Session, () => account)] }).pipe(
      Effect.provideService(Names, memoryNames("ann"))
    )
  );
  const directory = runtime.handle(Directory);
  const stateOf = () => Realm.untracked(runtime.realm, (read) => read(directory.state)._tag);
  await Effect.runPromise(directory.read);
  expect(stateOf()).toBe("Ready");

  await Effect.runPromise(runtime.workflow(SignOut));

  expect(stateOf()).toBe("Idle");
});
// #endregion
