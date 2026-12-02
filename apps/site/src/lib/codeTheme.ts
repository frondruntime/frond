import { codeTheme as sharedTheme } from "@frondruntime/site-kit/code-theme";
import { palette } from "@frondruntime/site-kit/palette";

/** Frond's accent, the value `src/styles/site.css` gives `--accent`. */
export const frondAccent = "#91f29a";

/**
 * The shared code theme in Frond's hue: every token the shared theme paints in its accent is
 * painted in Frond's instead, and the rest stays as the shared theme has it.
 */
export const codeTheme = {
  ...sharedTheme,
  name: "frond-dark",
  settings: sharedTheme.settings.map((entry) =>
    entry.settings.foreground === palette.accent
      ? { ...entry, settings: { ...entry.settings, foreground: frondAccent } }
      : entry
  ),
};
