// The samples the /effect page prints beside the ones it takes from `sections.tsx`, one region
// each. The site's type check compiles this file, and `effect.test.ts` runs its context sample.
// Importing this file starts nothing.
import { Frond } from "@frondruntime/core";
import { Realm } from "@frondruntime/sorus";
import { Context, Effect, Logger } from "effect";
import { SignOut } from "./sections";

// #region context
// A reference has a default, so a node may read it, and the app may provide its own value.
const Region = Context.Reference("app/Region", { defaultValue: () => "eu" });

class Catalog extends Frond.Node(
  {
    name: "Catalog",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ region: string }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const region = yield* Region;
        yield* Effect.logInfo("catalog loaded", { region });
        return { region };
      },
      { timeout: "5 seconds" }
    ),
  }
) {}

// Nodes run in the context the runtime started in: this region, and these loggers.
const startInRegion = Frond.Runtime.start({ realm: Realm.make(), closeTimeout: "5 seconds" }).pipe(
  Effect.provideService(Region, "us"),
  Effect.provide(Logger.layer([Logger.consoleJson]))
);
// #endregion

// #region outcome
const signOut = async (runtime: Frond.Runtime) => {
  const outcome = await Frond.runEffect(runtime.workflow(SignOut));
  switch (outcome._tag) {
    case "Success":
      return "signed out";
    case "Failure":
    case "Defect":
      return Frond.Report.from(outcome)?.code;
    case "Interrupted":
      return outcome.reason;
  }
};

// #endregion

export { Catalog, Region, signOut, startInRegion };
