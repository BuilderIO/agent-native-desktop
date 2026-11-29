import type { ReactNode } from "react";

import { AppIconBadge } from "./AppIcon";

import { shellAppKey, type ShellAppEntry } from "./appProfile";

export interface AppsLauncherProps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly className?: string;
  readonly isPinned?: (entry: ShellAppEntry) => boolean;
  readonly pinnedLabel?: ReactNode;
}

export function AppsLauncher({
  entries,
  onOpen,
  className,
  isPinned,
  pinnedLabel,
}: AppsLauncherProps) {
  if (entries.length === 0) return null;
  const pinned = entries.filter((entry) => isPinned?.(entry));
  const workspaces = new Map<string, { name: string; entries: ShellAppEntry[] }>();
  for (const entry of entries) {
    if (isPinned?.(entry)) continue;
    let workspace = workspaces.get(entry.workspaceId);
    if (!workspace) {
      workspace = { name: entry.workspaceName, entries: [] };
      workspaces.set(entry.workspaceId, workspace);
    }
    workspace.entries.push(entry);
  }
  const groups = [
    ...(pinned.length ? [{ id: "pinned", label: pinnedLabel, entries: pinned }] : []),
    ...[...workspaces].map(([id, workspace]) => ({
      id,
      label: workspace.name,
      entries: workspace.entries,
    })),
  ];
  return (
    <div
      className={["flex w-full flex-col gap-3", className].filter(Boolean).join(" ")}
      data-slot="apps-launcher"
    >
      {groups.map((group) => (
        <section key={group.id} data-workspace-group={group.id}>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="min-w-0 truncate">{group.label}</span>
            <span aria-hidden="true" className="h-px flex-1 bg-border/50" />
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2">
            {group.entries.map((entry) => (
              <button
                key={shellAppKey(entry)}
                type="button"
                data-app-id={entry.catalogId ?? entry.appId}
                data-workspace-id={entry.workspaceId}
                onClick={() => onOpen(entry)}
                className="group/app-tile flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border border-border/65 bg-card/70 px-3 py-2.5 text-left shadow-xs transition-[background-color,border-color,transform] duration-150 hover:border-border hover:bg-accent/50 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <AppIconBadge entry={entry} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {entry.displayName}
                  </span>
                  {group.id === "pinned" ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {entry.workspaceName}
                    </span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
