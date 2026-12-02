# Backport to @frondruntime/site-kit

Pieces the Frond landing copies locally because the kit does not ship them
(LOOK-06: shared components belong in the kit, not in a copy). Each was taken
from Sorus's `apps/site`; once the kit carries it, both sites drop their copy.

In the kit since site-kit#3 (`c83de59`), and dropped here: the point layout
(`.points`, `.point`, `.point-text`, `.point-stack`, `.point-sticky`), the
section shell, trace, id, and header with its docs links (`styles/landing.css`),
and the primary action's beam frame (`design-system.css`). Sorus still carries
its own copies (`.sorus-point*`, `.is-mirrored`, `.sorus-point-list`) until it
moves onto the kit.

| Piece | Copied from (Sorus) | Copied to (Frond) | Note |
| --- | --- | --- | --- |
| Inline compiler errors: `.code-error-span`, `.code-error-note`, `.code-error-carets`, `.is-label` | `src/styles/landing.css` | `src/styles/landing.css` | LOOK-06 lists inline errors as a shared component. |
| Error-mark highlighter: `takeErrorMarks`, `errorNotes` transformer, `oneMarkPerLine`, `highlightSample` | `src/lib/landingSamples.ts` | `src/lib/highlightSample.ts` | Pairs with the CSS above; should be one kit export (e.g. `./highlight-sample`). |
| Region body extraction (`regionBody`: trim, drop `@ts-expect-error` lines) | `src/lib/landingSamples.ts` | `src/lib/highlightSample.ts` | Kit has `./regions`; check whether it already covers this before backporting. |
| Hero layout: `.hero-top`, graph backdrop + mask, lede `--bg` halo, `.frond-dock`, ≤900px / ≤40rem rules | `src/styles/landing.css` | `src/styles/landing.css` | Base `.hero-content`/`.hero-title`/`.hero-line`/`.hero-actions` (30–80) too. |
| OG image generator | none (Sorus's is a hand-made PNG) | — | Both sites lack a script. Frond's card was rendered once with headless Chrome from a throwaway HTML page (mark top left, hero headline bottom left, the hero graph as beams on the right, Plex Mono from `.astro/fonts`); a kit generator taking the headline, lit word and art would keep them in step. |
| Frond drawing: a stem with alternating, tapering leaves at a 5:8 rise, text set along each branch, drawn in the canvas's own pixels | `src/lib/frondGraph.ts` | `src/components/landing/runtimeFrond.ts` (layout) and `RuntimeGraphIsland.tsx` (SVG plus HTML name buttons), `.frond-*` in `src/styles/landing.css` | Both heroes now draw the same shape from separate code. A kit layout taking an ordered list of leaves (with pads per leaf) and returning points would serve both; the rendering stays per site. Frond's names are real buttons over an `aria-hidden` SVG, which Sorus could take too. |
| Graph as beams (React Flow node and edge styles) | — (Frond only) | — (removed) | No longer used: the hero and the sign-out, cycle and ticker demos are drawn as fronds (see Frond drawing), and the GRAPHS block is gone. `@xyflow/react` is still a dependency of `apps/site` until the owner drops it. |
| `display: contents` island pattern | — (Frond only) | `src/styles/landing.css` HERO block (`.runtime-hero > astro-island`, `.runtime-flow-widget`) | Lets one island put its canvas and inspector into two grid cells of the hero. Worth a kit note beside the hero-top layout. |
| Small frond widget: one leaf per node (`BranchLeaf`), an `is-active` (glowing, a running call or live work) and `is-evicted` (dimmed, dashed) state, an event log beside or under the drawing (see Event log), and `$ …` trigger buttons | — (Frond only) | `src/components/landing/BranchLeaf.tsx`, `.frond-widget`, `.frond-canvas`, `.frond-trigger` in `src/styles/landing.css` | The sign-out run, the dependency cycle and the live ticker share it. Sorus has no point demos yet; a kit version would take the leaves and the log lines. |
| Event log: the tail of a run's events in four columns (`seq`, tag, `node #instance` or the workflow, the end or reason), a fixed row count, the newest row's tag lit, `Failure` and `Defect` in red | — (Frond only) | `src/components/landing/EventLog.tsx`, `useReplay.ts`, `.event-log*` and `.frond-stage` in `src/styles/landing.css` | Replaces the `.frond-log` `<pre>` of the small frond widget. It takes events and a shown count, so a replay, a stepped demo and a static tail share it. The events are fixtures a site test (`src/landing/demoRuns.test.ts`) holds to a real run; a kit version would keep the component and leave the fixtures to each site. |
| Hero second paragraph (`.lede-small`), numbered principles (`.sorus-principle-number`, `.sorus-principles` columns) | `src/styles/landing.css` | `src/styles/landing.css` (`.lede-small`, `.principle-number`, `.principles`, `.fused-two`) | Both landings number six principles the same way; one kit class pair would serve both. |
| "When it fits" lists: one line per situation, bulleted with the docs' leaflet, green to reach and red to skip (`.fit-reasons`) | — (Frond only) | `src/styles/landing.css` (`.fit-reasons`) | A kit version would serve any landing that has a fit section. |
| An opt-in package's tag: a beam frame beside the package's name under a section heading (`.package-tag`, `.package-line`) | `src/styles/landing.css` (`.sorus-block-tag`) | `src/styles/landing.css` (`.package-tag`) | Both sites draw the same tag, so it belongs in the kit (LOOK-06). |
