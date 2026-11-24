import { ChevronDown, LayoutGrid } from "lucide-react";
import { useId, type ReactNode } from "react";

import { AppIcon } from "./AppIcon";

import { shellAppKey, type ShellAppEntry } from "./appProfile";

export interface AppCatalogProps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly selectedKey?: string | null;
  readonly collapsed?: boolean;
  readonly onCollapsedChange?: (collapsed: boolean) => void;
  readonly className?: string;
  readonly renderAction?: (entry: ShellAppEntry) => ReactNode;
  readonly renderBadge?: (entry: ShellAppEntry) => ReactNode;
  readonly headerAction?: ReactNode;
  readonly isPinned?: (entry: ShellAppEntry) => boolean;
  readonly pinnedLabel?: ReactNode;
  readonly renderWorkspaceAction?: (workspaceId: string) => ReactNode;
}

export function AppCatalog({
  entries,
  onOpen,
  selectedKey,
  collapsed = false,
  onCollapsedChange,
  className,
  renderAction,
  renderBadge,
  headerAction,
  isPinned,
  pinnedLabel,
  renderWorkspaceAction,
}: AppCatalogProps) {
  const listId = useId();
  if (entries.length === 0 && !headerAction) return null;
  const pinned = entries.filter((entry) => isPinned?.(entry));
  const workspaces = new Map<string, { name: string; entries: ShellAppEntry[] }>();
  for (const entry of entries) {
    let workspace = workspaces.get(entry.workspaceId);
    if (!workspace) {
      workspace = { name: entry.workspaceName, entries: [] };
      workspaces.set(entry.workspaceId, workspace);
    }
    if (!isPinned?.(entry)) workspace.entries.push(entry);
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
      className={["flex min-h-0 flex-col gap-px px-2 pb-1", className].filter(Boolean).join(" ")}
      data-slot="app-catalog"
    >
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={listId}
          onClick={() => onCollapsedChange?.(!collapsed)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 pt-2 pb-1 text-left text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <LayoutGrid aria-hidden="true" className="size-3" />
          <span className="flex-1">Apps</span>
          <ChevronDown
            aria-hidden="true"
            className={["size-3 shrink-0", collapsed ? "-rotate-90" : null]
              .filter(Boolean)
              .join(" ")}
          />
        </button>
        {headerAction}
      </div>
      <div
        id={listId}
        className={[
          "max-h-[35vh] min-h-0 flex-col gap-px overflow-y-auto overscroll-contain",
          collapsed ? "hidden" : "flex",
        ].join(" ")}
      >
        {groups.map((group) => (
          <section key={group.id} data-workspace-group={group.id}>
            <div className="flex min-h-6 items-center gap-1 px-2 pt-1 text-xs text-sidebar-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              {group.id !== "pinned" ? renderWorkspaceAction?.(group.id) : null}
            </div>
            <ul className="flex flex-col gap-px" role="list">
              {group.entries.map((entry) => {
                const isSelected = selectedKey === shellAppKey(entry);
                const action = renderAction?.(entry);
                const badge = renderBadge?.(entry);
                return (
                  <li
                    key={shellAppKey(entry)}
                    data-slot="app-row"
                    data-selected={isSelected ? "true" : undefined}
                    className={[
                      "group/app-row flex items-center rounded-md transition-colors hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
                      isSelected ? "bg-sidebar-row-active hover:bg-sidebar-row-active" : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <button
                      type="button"
                      data-app-id={entry.catalogId ?? entry.appId}
                      data-workspace-id={entry.workspaceId}
                      aria-current={isSelected ? "page" : undefined}
                      onClick={() => onOpen(entry)}
                      className={[
                        "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center rounded bg-sidebar-row-hover text-2xs font-semibold text-sidebar-muted-foreground uppercase">
                        <AppIcon entry={entry} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{entry.displayName}</span>
                      {badge}
                      {group.id === "pinned" ? (
                        <span className="max-w-20 truncate text-xs text-sidebar-muted-foreground">
                          {entry.workspaceName}
                        </span>
                      ) : null}
                    </button>
                    {action ? (
                      <div
                        data-slot="app-row-action"
                        className="flex shrink-0 items-center gap-1 pr-1 opacity-0 transition-opacity group-hover/app-row:opacity-100 group-focus-within/app-row:opacity-100 has-[[aria-expanded=true]]:opacity-100"
                      >
                        {action}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
