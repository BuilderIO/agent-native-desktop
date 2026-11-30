import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { AppIconBadge } from "./AppIcon";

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
  /** A built-in entry shown above the workspace groups, such as the browser. */
  readonly leadingRow?: ReactNode;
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
  leadingRow,
}: AppCatalogProps) {
  const listId = useId();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedKey || collapsed) return;
    scrollContainerRef.current
      ?.querySelector<HTMLElement>('[data-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [collapsed, selectedKey]);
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
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--control-radius) px-2 text-left text-xs font-medium text-sidebar-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <span className="min-w-0 truncate">Apps</span>
          <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-sidebar-border/50" />
          <ChevronDown
            aria-hidden="true"
            className={[
              "size-3 shrink-0 transition-transform duration-150",
              collapsed ? "-rotate-90" : null,
            ]
              .filter(Boolean)
              .join(" ")}
          />
        </button>
        {headerAction}
      </div>
      <div
        ref={scrollContainerRef}
        id={listId}
        className={[
          "max-h-[35vh] min-h-0 flex-col gap-px overflow-y-auto overscroll-contain",
          collapsed ? "hidden" : "flex",
        ].join(" ")}
      >
        {leadingRow}
        {groups.map((group) => (
          <section key={group.id} data-workspace-group={group.id}>
            <div className="flex min-h-6 items-center gap-1 px-(--sidebar-row-content-inset) pt-1 text-2xs font-medium text-sidebar-muted-foreground/80">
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
                      "group/app-row flex h-8 items-center rounded-(--control-radius) transition-colors hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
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
                        "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm text-sidebar-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isSelected ? "font-medium text-sidebar-foreground" : null,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <AppIconBadge entry={entry} size="sm" />
                      <span className="min-w-0 flex-1 truncate">{entry.displayName}</span>
                      {badge}
                      {group.id === "pinned" ? (
                        <span className="max-w-20 truncate text-2xs text-sidebar-muted-foreground">
                          {entry.workspaceName}
                        </span>
                      ) : null}
                    </button>
                    {action ? (
                      <div
                        data-slot="app-row-action"
                        className="flex shrink-0 items-center gap-0.5 pr-1 opacity-0 transition-opacity group-hover/app-row:opacity-100 group-focus-within/app-row:opacity-100 has-[[aria-expanded=true]]:opacity-100"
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
