import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

// Only summarize an exact inspection command in a known canvas mod workspace.
// Never describe arbitrary shell input, extra arguments or another cwd as inspection.
export function modCommandSummary(
  detail: string | null | undefined,
  root: string | undefined,
  resolve: MessageResolver,
) {
  const id = root
    ?.replaceAll("\\", "/")
    .match(/\/launcher-packages\/editor-styles\/([a-z0-9-]+)\/?$/)?.[1];
  if (!id || !detail) return;
  const app = artcraftCatalog.find((entry) => entry.id === id);
  if (!app) return;
  const command = /^\s*\{\s*"command"\s*:\s*"([^"\\]+)"\s*\}\s*$/.exec(detail)?.[1] ?? detail;
  if (!/^(?:ls(?: -la)?(?:; | && )cat mod\.css|ls(?: -la)?|cat mod\.css)$/.test(command.trim()))
    return;
  return resolve(msg("Inspect mod files for {name}"), { name: app.name });
}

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
