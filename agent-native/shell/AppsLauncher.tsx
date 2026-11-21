import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";

import { AppIcon } from "./AppIcon";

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
          <div className="mb-1.5 text-xs text-muted-foreground">{group.label}</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {group.entries.map((entry) => (
              <button
                key={shellAppKey(entry)}
                type="button"
                data-app-id={entry.catalogId ?? entry.appId}
                data-workspace-id={entry.workspaceId}
                onClick={() => onOpen(entry)}
                className="group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-border/70 bg-background/60 p-3 text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="flex items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/70 text-xs font-semibold text-muted-foreground uppercase">
                    <AppIcon entry={entry} />
                  </span>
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
                  {entry.source !== "crm-beta" ? (
                    <ArrowUpRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                    />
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
