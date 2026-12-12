// Shorten only unambiguous edits inside this app. Mixed or unrecognized
// requests keep the complete provider description, including outside paths.
export function launcherApprovalPaths(detail: string | null | undefined, root: string | undefined) {
  if (!detail || !root || !/[/\\]launcher-packages[/\\]/.test(root)) return;
  const separator = root.startsWith("/") ? "/" : "\\";
  const prefix = root.endsWith(separator) ? root : root + separator;
  const rows = [];
  for (const line of detail.split("\n")) {
    const match = /^(add|update|delete) (.+)$/.exec(line);
    if (!match || !match[2]!.startsWith(prefix)) return;
    const file = match[2]!.slice(prefix.length);
    if (file.split(/[/\\]/).some((part) => !part || part === "." || part === "..")) return;
    rows.push(match[1] + " " + file);
  }
  return rows.join("\n");
}
