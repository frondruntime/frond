import type { LlmsSite } from "@frondruntime/site-kit/llms";
import { docsPath } from "@frondruntime/site-kit/sidebar";
import type { HeaderLink, SidebarGroup, SiteIdentity } from "@frondruntime/site-kit/types";
import nav from "./config/nav.json";

/** What every page's head says about the site (`BaseLayout` in `@frondruntime/site-kit`). */
export const site: SiteIdentity = {
  name: "Frond",
  url: "https://frondruntime.dev",
  description: "Frond — a node graph runtime for TypeScript and React, built on Sorus and Effect.",
  ogImageAlt:
    "React renders. The runtime is Frond. Beside the headline, a graph of runtime nodes with one path lit.",
  repositoryUrl: "https://github.com/frondruntime/frond",
  licenseUrl: "https://opensource.org/licenses/MIT",
  author: {
    name: "Roman Dubinin",
    url: "https://romanonthego.dev",
    id: "https://romanonthego.dev/#person",
    twitterHandle: "@romanonthego",
    sameAs: [
      "https://github.com/romanonthego",
      "https://x.com/romanonthego",
      "https://www.linkedin.com/in/romanonthego/",
    ],
  },
  // The publisher Frond's and Sorus's sites both name, with the same `@id` and facts.
  organization: {
    id: "https://frondruntime.dev/#organization",
    name: "Frond",
    url: "https://frondruntime.dev",
    profile: "https://github.com/frondruntime",
  },
};

export const sidebar: ReadonlyArray<SidebarGroup> = nav.groups;

/** Sorus's site, which the hero's lede and the Sorus band link to. */
export const sorusSite = "https://sorus.frondruntime.dev";

export const headerLinks: ReadonlyArray<HeaderLink> = [
  { id: "docs", label: "Docs", href: docsPath("start") },
  { id: "github", label: "GitHub", href: site.repositoryUrl, newTab: true },
  { id: "llms", label: "llms.txt", href: "/llms.txt", newTab: true },
];

export const footer = {
  mark: "FROND",
  credit: { label: "romanonthego", href: "https://romanonthego.dev" },
  repositoryUrl: site.repositoryUrl,
};

/** What the banner on every page says (`components/ReleaseBanner.astro`). */
export const banner = {
  label: "1.0 alpha",
  detail:
    "Frond 1.0 is in alpha under npm's next tag, and its API may change before 1.0.0. The latest tag is still the 0.x line.",
};

/** What `/llms.txt`, `/llms-full.txt`, and each page's Markdown copy say about the site. */
export const llms: LlmsSite = {
  name: site.name,
  url: site.url,
  description: site.description,
  intro:
    "Each link points to the Markdown source of a documentation page; the HTML page is at the same URL without `.md` (without `/index.md` for a section page).",
  fullIntro:
    "This file is generated mechanically from the Markdown source for the Frond documentation.",
  sidebar,
};
