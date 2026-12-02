---
name: documentation-voice
description: Write and revise documentation pages in one voice with two registers. Use when writing, rewriting, or reviewing a documentation page, a README, a guide, or a design rationale; when asked about the tone or voice of documentation; or when a page reads as either a bare specification or a blog post. Not for commit messages, code comments, or replies to the user.
metadata:
  version: "0.1.0"
  rule-prefix: DOC
---

# Documentation voice

The first reader of a documentation page is an agent that will act on it. The
second is a person who reviews what the agent did. The agent needs exact
facts and the reason behind each rule, so it can handle a case the page does
not list. The person needs to read the page without decoding it. Decoration
serves neither.

The voice sits between a bare specification and an essay, and it has two
registers. Which one a page takes depends on what the page is for, not on
who wrote it. The project's own rules (its `AGENTS.md`, its page template,
its vocabulary) win over this skill everywhere they speak.

## Pick the register

| The page | Register |
| --- | --- |
| Says what to call, what a call does, what is allowed: an API page, a how-to, a rule list, a migration table | **Reference** |
| Says why: a design rationale, a comparison with another tool, a trade-off, a decision and what it cost | **Explanation** |

A page takes one register. A reference page that needs three paragraphs of
why links to an explanation page instead of growing them.

## Rules for both registers

- **DOC-01 Every fact survives.** A rewrite changes the prose, never the
  claims: what throws, when, how many times, in which order. Diff the claims
  of the new text against the old, not only the wording. Voice that costs a
  fact is wrong.
- **DOC-02 Every added reason is a claim.** Check it against the code or the
  design notes before writing it. A reason that cannot be checked is left
  out, or reported to the user as an inference. It never goes on the page
  as fact.
- **DOC-03 Nobody is addressed and nobody speaks.** No "you", no "I", no
  "we". The subject of a sentence is the thing: "A box is written inside
  `update`", "An event handler reads through `untracked`". An imperative is
  fine for a rule: "Never keep a `read` past its place."
- **DOC-04 Conclusion first.** A paragraph opens with its claim. A rule
  opens with the rule, then gives the reason.
- **DOC-05 One term per concept.** The word a page uses for a thing is the
  word every page uses. No synonyms for variety.
- **DOC-06 Concrete or absent.** Name the call, the error, the number. A
  sentence that cannot name its object is cut.
- **DOC-07 Flat conviction.** State what is so. "An update is atomic." No
  "generally", "should usually", "it is recommended". Where behavior is
  undecided or unverified, say exactly that, once.
- **DOC-08 No slop.** No "it is worth noting", "simply", "just", "powerful",
  "seamless", "robust", "under the hood", "let's". No sentence that
  announces what the next sentence says. No summary after the point is made.

## Reference register

Impersonal and short, with the reason attached.

- **DOC-10 A rule carries its reason or its failure.** One clause, on the
  rule itself: what breaks, what throws, or what the design buys. A rule
  with no reason reads as arbitrary, and an agent cannot extend it.
- **DOC-11 A dash aside is allowed only when it carries a fact.** One per
  paragraph at most.
- **DOC-12 No humor, no conversational connectors.** No "turns out", "well",
  "the thing is". They belong to the explanation register.
- **DOC-13 Tables and code samples carry no voice.** Leave them terse.

Before, a bare specification:

```markdown
- An update is synchronous. To write after an `await`, open a new update.
- A computed value or a watch's select never writes. An autorun writes only
  from an update inside `untracked`.
```

After:

```markdown
- An update is synchronous. A recipe that returns a promise throws at once and
  is undone, because a write after an `await` would land outside the update.
  Await first, then open a new update.
- Starting an update while reads are tracked throws. So a computed value or a
  watch's select never writes, and an autorun writes only from an update
  inside `untracked`.
```

Too far, an essay on a reference page:

```markdown
- An update is synchronous. Yes, that means no `await` in the middle — you
  await first, then open a new update.
```

## Explanation register

The author's own prose voice, trimmed. The page argues for a decision, so
the writer's conviction is part of the content.

- **DOC-20 Open on the claim the page defends.** Not on history, not on
  context.
- **DOC-21 Name the mechanism.** What causes what: which behavior of the
  alternative fails, on which input, and what the chosen design does there.
- **DOC-22 Voice is allowed in small doses.** Dash asides, "turns out",
  dry humor: at most one such move per paragraph, and none that an agent
  could read as a claim. A joke that states something false about the
  system is cut.
- **DOC-23 Name what the decision cost.** A rationale that lists only gains
  is advertising.
- **DOC-24 End on the decision.** No recap.

Sample:

```markdown
MobX solves the right problem with too many surfaces. A field becomes
observable five different ways, and the proxy underneath changes behavior with
subclassing and field redeclaration — fine until it isn't, and then it is an
afternoon in the debugger.

Pinna keeps what people rely on (granular reads, getters that cache, watchers)
and draws hard edges around it: one way to declare a model, one way to write,
an error instead of silent misuse.

Effect's `Atom` was the obvious base. Turns out its recompute is eager and
depth-first, so an unbatched write glitches a diamond. Pinna owns its graph.
```

## Revising a page

1. Pick the register from the table.
2. List the page's claims before touching the prose.
3. Rewrite. In the reference register, add the reason to each rule that
   lacks one, from the code or the design notes (DOC-02).
4. Diff the claims: every old claim is still there, and every new one has a
   source.
5. Report to the user any reason that is an inference, and any claim the
   old page made that the code does not support.

## Check before finishing

- Any "you", "I", or "we" left?
- Any rule on a reference page with no reason and no failure named?
- Any reason with no source?
- Any term used under two names?
- Any sentence that could be cut with no loss of fact or reason?
- On an explanation page: is the cost of the decision stated?
