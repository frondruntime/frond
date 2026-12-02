/**
 * Copies the documentation corpus from `docs/public/` in this repository into `src/content/docs/`,
 * where Astro's content collection can see it. `syncDocs` from `@frondruntime/site-kit/sync` does
 * the copy and its checks: a sidebar entry with no page, or an empty corpus, fails the sync. A
 * page prints code only as a region of a sample in `src/docs-samples/`, named on a line of its own
 * as `<!-- region <file>#<name> -->`, so `astro check` compiles what the pages print.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SyncError, syncDocs } from "@frondruntime/site-kit/sync";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

try {
  const { pages, regions } = syncDocs({
    corpus: resolve(appRoot, "../../docs/public"),
    content: join(appRoot, "src/content/docs"),
    nav: join(appRoot, "src/config/nav.json"),
    samples: join(appRoot, "src/docs-samples"),
  });
  console.log(
    `[sync-docs] copied ${pages} pages into src/content/docs, inlining ${regions} regions`
  );
} catch (error) {
  if (!(error instanceof SyncError)) throw error;
  console.error(`[sync-docs] ${error.message}`);
  process.exit(1);
}
