// The people on the server, and one profile per person. A profile goes stale 30 seconds after it
// landed and loads again the next time someone looks at it.
import { Frond } from "@frondruntime/core";
import { Box } from "@frondruntime/sorus";
import type { Person } from "../protocol/chat";
import { Session, tokenOf } from "./session";
import { Transport } from "./transport";

export class People extends Frond.Node(
  {
    name: "People",
    key: Frond.Key.singleton(),
    result: Frond.Result.type<{ userIds: ReadonlyArray<string> }>(),
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      session: Frond.Dependency.on(Session),
    })),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport, session } = context.dependencies;
        const userIds = yield* transport.result.People({ token: tokenOf(session) });
        return { userIds };
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

export class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.structure<{ readonly userId: string }>(),
    result: Frond.Result.type<{ $person: Box<Person> }>(),
    dependencies: Frond.Dependencies(() => ({
      transport: Frond.Dependency.on(Transport),
      session: Frond.Dependency.on(Session),
    })),
    resultValidity: { policy: "timeBound", staleAfter: "30 seconds" },
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const { transport, session } = context.dependencies;
        const person = yield* transport.result.Profile({
          token: tokenOf(session),
          userId: context.key.userId,
        });
        return { $person: Box.make(context.realm, person) };
      },
      { timeout: "10 seconds" }
    ),
    refresh: Frond.Refresh(
      function* (context) {
        const { transport, session } = context.dependencies;
        const person = yield* transport.result.Profile({
          token: tokenOf(session),
          userId: context.key.userId,
        });
        context.update((_read, write) => write(context.result.$person, person));
      },
      { timeout: "10 seconds" }
    ),
  }
) {}
