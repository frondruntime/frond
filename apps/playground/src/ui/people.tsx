// Everyone on the server: one `useNodes` list reads every row's profile in one render, so a
// thousand profiles load side by side, not one after another.
import { useNode, useNodes } from "@frondruntime/react";
import { useValue } from "@frondruntime/sorus-react";
import { memo } from "react";
import { People, Profile } from "../app/people";

export function PeopleView() {
  const people = useNode(People);
  const profiles = useNodes(people.result.userIds.map((userId) => [Profile, { userId }] as const));
  return (
    <section className="people">
      <h2>{profiles.length} people</h2>
      <ul>
        {profiles.map((profile) => (
          <PersonRow key={profile.key.userId} profile={profile} />
        ))}
      </ul>
    </section>
  );
}

const PersonRow = memo(function PersonRow({ profile }: { readonly profile: Profile }) {
  const person = useValue(profile.result.$person);
  return (
    <li>
      {person.name} <span className="muted">{person.status}</span>
    </li>
  );
});
