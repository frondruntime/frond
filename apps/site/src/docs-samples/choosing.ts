// Printed by docs/public/work/choosing.md.
import { Frond } from "@frondruntime/core";
import { Box, Realm } from "@frondruntime/sorus";
import { Context, type Effect } from "effect";

// #region nickname
/** The server refused the name: another person shows it. */
class NicknameTaken extends Frond.Failure.Tagged("NicknameTaken")<{ readonly name: string }>({
  recovery: "none",
  report: "expected",
}) {}

// How the app reaches the account server. The host and each test provide it.
interface Accounts {
  readonly nickname: () => Effect.Effect<string>;
  readonly rename: (name: string) => Effect.Effect<string, NicknameTaken>;
}

const Accounts = Context.Reference<Accounts>("app/Accounts", {
  defaultValue: () => {
    throw new Error("app/Accounts is not provided: provide it around Frond.Runtime.start");
  },
});

class Nickname extends Frond.Node(
  {
    name: "Nickname",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ $name: Box<string>; $draft: Box<string> }>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const name = yield* (yield* Accounts).nickname();
        return { $name: Box.make(context.realm, name), $draft: Box.make(context.realm, name) };
      },
      { timeout: "10 seconds" }
    ),
    operations: {
      // One server call that changes one node: an operation, not a workflow.
      rename: Frond.Operation(
        function* (context, name: string) {
          const saved = yield* (yield* Accounts).rename(name);
          yield* Frond.Journal.stage((stage) =>
            Frond.Journal.update(stage, (_read, write) => write(context.result.$name, saved))
          );
          return saved;
        },
        { admission: "queue", timeout: "10 seconds" }
      ),
    },
  }
) {
  /** What the person is typing: UI state, shown at once, outside any operation. */
  setDraft(text: string): void {
    Realm.update(this.realm, (_read, write) => write(this.result.$draft, text));
  }
}

// #endregion

export { Accounts, Nickname, NicknameTaken };
