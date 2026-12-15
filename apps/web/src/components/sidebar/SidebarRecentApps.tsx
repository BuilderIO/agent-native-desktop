import { type ShellAppEntry } from "@agent-native/shell";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { memo, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { AppTile } from "../launcher/StoreArt";
import { acquire, recordLaunch, useLibrary } from "../launcher/library";
import { deriveRecentApps, isRecentAppActive, type RecentAppRow } from "./recentApps.logic";

const RecentAppItem = memo(function RecentAppItem(props: {
  row: RecentAppRow;
  active: boolean;
  onOpen: (row: RecentAppRow) => void;
}) {
  const { row } = props;
  const name = row.kind === "workspace" ? row.entry.displayName : row.app.name;
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      props.onOpen(row);
    }
  };
  return (
    <li className="list-none">
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={`app:${row.id}`}
        data-testid="sidebar-row-app"
        aria-label={name}
        aria-current={props.active ? "page" : undefined}
        className={cn(
          "group/sidebar-row relative flex h-9 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-md px-2.5 text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.active
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
        onClick={() => props.onOpen(row)}
        onKeyDown={handleKeyDown}
      >
        <AppTile app={row.kind === "workspace" ? row.entry : row.app} small />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-start text-sm font-medium group-hover/sidebar-row:text-foreground",
            props.active ? "text-foreground" : "text-secondary-label/70",
          )}
        >
          {name}
        </span>
      </div>
    </li>
  );
});

/** Apps the launcher opened recently, as flat rows beside the conversations in Recent. */
export function SidebarRecentApps(props: {
  entries: readonly ShellAppEntry[];
  openWorkspaceApp: ShellAppEntry | null;
  onOpenWorkspaceApp: (entry: ShellAppEntry) => void;
}) {
  const { library, active: activeEditorId } = useLibrary();
  const rows = deriveRecentApps({
    recent: library.recent,
    workspaceEntries: props.entries,
    editors: artcraftCatalog,
    installed: library.installed,
  });
  const { onOpenWorkspaceApp } = props;
  const open = (row: RecentAppRow) => {
    if (row.kind === "workspace") {
      recordLaunch(row.entry.profileId);
      onOpenWorkspaceApp(row.entry);
    } else void acquire(row.app, "open");
  };
  const active = {
    workspaceProfileId: props.openWorkspaceApp?.profileId ?? null,
    editorId: activeEditorId,
  };
  return (
    <>
      {rows.map((row) => (
        <RecentAppItem
          key={`app:${row.id}`}
          row={row}
          active={isRecentAppActive(row, active)}
          onOpen={open}
        />
      ))}
    </>
  );
}
