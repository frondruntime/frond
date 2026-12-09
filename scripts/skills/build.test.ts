import { describe, expect, test } from "bun:test";
import { buildSkills, differences } from "./build.ts";
import { skills } from "./manifest.ts";
import { loadNames, unresolved } from "./names.ts";

// The TypeScript program behind the name check takes a few seconds.
const slow = 60_000;

describe("skills/frond-*", () => {
  test(
    "is what scripts/skills/build.ts writes",
    async () => {
      // `buildSkills` throws on an unresolved name, a hub block or a docs section in no
      // skill, a broken link, and a size over budget; the message names each.
      const files = buildSkills(await loadNames());
      expect(differences(files)).toEqual([]);
    },
    slow
  );

  test(
    "the name check fails on a name no package exports",
    async () => {
      const names = await loadNames();
      expect(
        unresolved(
          names,
          "probe",
          "`Frond.Outcome.getOrThrow` `handle.retry` `runtime.collected` `context.update` `useNode` `useValue` `ReadError` `TypeError` `runtime/runtime.ts`"
        )
      ).toEqual([]);
      expect(unresolved(names, "probe", "`Frond.Outcome.unwrap`")).toEqual([
        "probe: Frond.Outcome.unwrap is no member of Frond.Outcome",
      ]);
      expect(unresolved(names, "probe", "`Frond.Lane.define`")).toEqual([
        "probe: Frond.Lane is no member of Frond",
      ]);
      expect(unresolved(names, "probe", "`handle.reload`")).toEqual([
        "probe: handle.reload is no member of a handle",
      ]);
      expect(unresolved(names, "probe", "`context.commit`")).toEqual([
        "probe: context.commit is no member of a context",
      ]);
      expect(unresolved(names, "probe", "`useFrond`")).toEqual([
        "probe: useFrond is no hook of Frond React, Sorus React, or React",
      ]);
      expect(unresolved(names, "probe", "`AcquireError`")).toEqual([
        "probe: AcquireError is no error a package exports",
      ]);
    },
    slow
  );
});

describe("the trigger prompts", () => {
  const known = new Set(skills.map((skill) => skill.name));
  const loadsOf = new Map<string, string>();
  for (const skill of skills)
    for (const prompt of skill.prompts.loads) loadsOf.set(prompt, skill.name);

  for (const skill of skills) {
    test(`${skill.name} has five of each kind, each one consistent`, () => {
      expect(skill.prompts.loads.length).toBeGreaterThanOrEqual(5);
      expect(skill.prompts.skips.length).toBeGreaterThanOrEqual(5);
      for (const { prompt, expected } of skill.prompts.skips) {
        expect(expected === "none" || known.has(expected)).toBe(true);
        expect(expected).not.toBe(skill.name);
        // A prompt that loads one skill is expected there by every skill that skips it.
        const loads = loadsOf.get(prompt);
        if (loads !== undefined) expect(expected).toBe(loads);
      }
    });
  }

  test("no prompt loads two skills", () => {
    const all = skills.flatMap((skill) => skill.prompts.loads);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("skills.sh.json", () => {
  test("groups every skill once and names no other", async () => {
    const config = (await Bun.file(new URL("../../skills.sh.json", import.meta.url)).json()) as {
      readonly groupings: ReadonlyArray<{
        readonly title: string;
        readonly skills: ReadonlyArray<string>;
      }>;
    };
    const grouped = config.groupings.flatMap((group) => group.skills);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped].sort()).toEqual(skills.map((skill) => skill.name).sort());
    for (const group of config.groupings) expect(group.title.length).toBeGreaterThan(0);
  });
});

describe("docs/public/start/skills.md", () => {
  test("lists every skill once and names no other", async () => {
    const page = await Bun.file(
      new URL("../../docs/public/start/skills.md", import.meta.url)
    ).text();
    const listed = [...page.matchAll(/^\| `(frond-[a-z-]+)` \|/gm)].map((match) => match[1]);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(skills.map((skill) => skill.name).sort());
  });
});
