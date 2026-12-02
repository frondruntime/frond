// Printed by docs/public/nodes/dependencies.md.
import { Frond } from "@frondruntime/core";
import { Context, Data, Effect } from "effect";

// #region session
// Where the host keeps the name the person signed in with. It has no default a body could use, so
// the default throws and the host provides it around `Frond.Runtime.start`.
interface NameStore {
  readonly load: () => string | undefined;
  readonly save: (name: string) => void;
  readonly clear: () => void;
}

const Names = Context.Reference<NameStore>("app/Names", {
  defaultValue: () => {
    throw new Error("app/Names is not provided: provide it around Frond.Runtime.start");
  },
});

/** No name is kept, so nobody is signed in: the screen shows the sign-in form. */
class SignedOut extends Data.TaggedError("SignedOut") {}

class Session extends Frond.Node(
  {
    name: "Session",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ token: Frond.Sensitive<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* () {
        const name = (yield* Names).load();
        if (name === undefined) {
          return yield* new SignedOut();
        }
        return yield* Effect.succeed({ token: Frond.Sensitive.seal(`token-${name}`) });
      },
      { timeout: "10 seconds", failures: { SignedOut: { recovery: "retry", report: "expected" } } }
    ),
  }
) {}

// #endregion

/** A name store in memory, holding `name` to start with, as a test provides it. */
const memoryNames = (name?: string): NameStore => {
  let kept = name;
  return {
    load: () => kept,
    save: (next) => {
      kept = next;
    },
    clear: () => {
      kept = undefined;
    },
  };
};

export { memoryNames, type NameStore, Names, Session, SignedOut };
