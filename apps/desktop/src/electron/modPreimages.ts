// Reconstruct only the old lines each patch actually depends on. Unique filler
// keeps unrelated hunks apart without downloading any upstream checkouts.
export function preimages(patches: string[]) {
  const files = new Map<string, string[]>();
  for (const patch of patches) {
    for (const diff of patch.split(/^diff --git /m).slice(1)) {
      const file = diff.split(" b/")[0]!.slice(2);
      if (diff.includes("\n--- /dev/null\n")) continue;
      const lines = files.get(file) ?? [];
      files.set(file, lines);
      for (const hunk of diff.split(/^@@ -/m).slice(1)) {
        const [header, ...body] = hunk.split("\n");
        let at = Number.parseInt(header!, 10) - 1;
        const old = body
          .slice(0, -1)
          .filter((line) => line === "" || line.startsWith(" ") || line.startsWith("-"))
          .map((line) => line.slice(1));
        // Patches can carry stale line numbers. Git locates the context by content.
        while (old.some((line, i) => lines[at + i] !== undefined && lines[at + i] !== line)) at++;
        for (const line of old) lines[at++] = line;
      }
    }
  }
  return files;
}
