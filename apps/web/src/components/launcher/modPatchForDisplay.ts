// Git's diff.suppressBlankEmpty omits the space on empty context lines.
// The renderer needs that marker to advance both line numbers. Keep the
// original patch for raw review, digest checks and Apply.
export function modPatchForDisplay(patch: string): string {
  if (!patch.includes("\n\n")) return patch;
  const lines = patch.split("\n");
  let before = 0;
  let after = 0;
  for (const [index, line] of lines.entries()) {
    if (!before && !after) {
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (header) {
        before = Number(header[1] ?? 1);
        after = Number(header[2] ?? 1);
      }
      continue;
    }
    if (line === "\\ No newline at end of file") continue;
    if (line === "" && index < lines.length - 1) lines[index] = " ";
    const prefix = lines[index]?.[0];
    if (prefix !== " " && prefix !== "+" && prefix !== "-") return patch;
    if (prefix !== "+") before--;
    if (prefix !== "-") after--;
    if (before < 0 || after < 0) return patch;
  }
  return before || after ? patch : lines.join("\n");
}
