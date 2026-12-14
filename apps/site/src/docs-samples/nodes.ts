// Printed by docs/public/nodes/nodes.md.
import { Frond } from "@frondruntime/core";
import { Effect } from "effect";

// #region profile
interface UserProfile {
  readonly id: string;
  readonly name: string;
}

class Profile extends Frond.Node(
  {
    name: "Profile",
    key: Frond.Key.structure<{ readonly userId: string }>(),
    result: Frond.Result.type<UserProfile>(),
  },
  {
    acquire: Frond.Acquire(
      function* (context) {
        const load = Frond.fromPromise("ProfileUnavailable", async (signal) => {
          const response = await fetch(`/api/users/${context.key.userId}`, { signal });
          if (!response.ok) throw new Error(`Profile request failed with ${response.status}`);
          return (await response.json()) as UserProfile;
        });
        // The wrap goes around the whole retry, so it classifies what the retry gives up with.
        return yield* Frond.Failure.classify(load.pipe(Effect.retry({ times: 2 })), {
          ProfileUnavailable: { recovery: "retry", report: "report" },
        });
      },
      { timeout: "10 seconds" }
    ),
  }
) {}

// #endregion

export { Profile };
