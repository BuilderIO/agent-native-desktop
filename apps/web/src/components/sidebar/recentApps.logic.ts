import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";

export type RecentAppRow =
  | { readonly kind: "workspace"; readonly id: string; readonly entry: ShellAppEntry }
  | { readonly kind: "editor"; readonly id: string; readonly app: ArtcraftApp };

/**
 * The launcher's launch history as flat rows. Ids that no longer resolve (an app the Labs filter hides,
 * a workspace that is disconnected, an editor that was removed) are skipped, so the list only shows
 * what the sidebar's own app list and the library would open.
 */
export function deriveRecentApps(input: {
  readonly recent: readonly string[];
  readonly workspaceEntries: readonly ShellAppEntry[];
  readonly editors: readonly ArtcraftApp[];
  readonly installed: Readonly<Record<string, unknown>>;
  readonly limit?: number;
}): RecentAppRow[] {
  const rows: RecentAppRow[] = [];
  const seen = new Set<string>();
  for (const id of input.recent) {
    if (seen.has(id)) continue;
    const entry = input.workspaceEntries.find((candidate) => candidate.profileId === id);
    if (entry) {
      rows.push({ kind: "workspace", id, entry });
    } else {
      const app = input.installed[id]
        ? input.editors.find((candidate) => candidate.id === id)
        : null;
      if (!app) continue;
      rows.push({ kind: "editor", id, app });
    }
    seen.add(id);
    if (rows.length >= (input.limit ?? 5)) break;
  }
  return rows;
}

export function isRecentAppActive(
  row: RecentAppRow,
  active: { readonly workspaceProfileId: string | null; readonly editorId: string | null },
): boolean {
  return row.kind === "workspace"
    ? row.entry.profileId === active.workspaceProfileId
    : row.app.id === active.editorId;
}
