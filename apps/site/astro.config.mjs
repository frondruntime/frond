import { unified } from "@astrojs/markdown-remark";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import { plexMono } from "@frondruntime/site-kit/fonts";
import { docsRehypePlugins, docsRemarkPlugins } from "@frondruntime/site-kit/plugins";
import { defineConfig } from "astro/config";
import { codeTheme } from "./src/lib/codeTheme.ts";

// The shared look, docs shell, and Markdown pipeline come from `@frondruntime/site-kit`;
// `src/site.ts` holds what they print about Frond.
export default defineConfig({
  site: "https://frondruntime.dev",
  trailingSlash: "never",
  // React renders the landing's graphs, the only islands the site has.
  integrations: [react(), sitemap()],
  // Downloaded at build time and served from the site's own origin.
  fonts: [plexMono],
  prefetch: {
    prefetchAll: true,
    defaultStrategy: "hover",
  },
  markdown: {
    // The corpus in `docs/public` is authored to read correctly on GitHub and in a clone; the
    // shared plugins turn that source into the site.
    processor: unified({
      remarkPlugins: docsRemarkPlugins({
        corpusPath: "docs/public",
        repositoryBlob: "https://github.com/frondruntime/frond/blob/master",
      }),
      rehypePlugins: docsRehypePlugins,
    }),
    shikiConfig: { theme: codeTheme },
  },
});
