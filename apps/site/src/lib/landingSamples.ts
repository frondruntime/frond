/**
 * One `// #region name` of a sample under `src/landing`, the source of every Frond sample the
 * landing page prints, so the site's type check compiles what the page shows.
 */
export function sampleRegion(source: string, name: string): string {
  const open = `// #region ${name}\n`;
  const start = source.indexOf(open);
  if (start === -1) {
    throw new Error(`Unknown sample region: ${name}`);
  }
  // A region may hold regions of its own, as `signOutNodes` holds one per node: it ends at its own
  // `#endregion`, and the inner markers are not printed.
  const lines: Array<string> = [];
  let depth = 0;
  for (const line of source.slice(start + open.length).split("\n")) {
    const marker = line.trim();
    if (marker.startsWith("// #region ")) {
      depth += 1;
    } else if (marker === "// #endregion") {
      if (depth === 0) break;
      depth -= 1;
    } else if (!line.includes("@ts-expect-error")) {
      lines.push(line);
    }
  }
  // A region inside a declaration prints from its own indentation, not the file's.
  const indent = Math.min(
    ...lines.filter((line) => line.trim() !== "").map((line) => line.search(/\S/))
  );
  return lines
    .map((line) => line.slice(indent))
    .join("\n")
    .trimEnd();
}
