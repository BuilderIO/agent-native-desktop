import { IconLayoutSidebarLeftExpand } from "@tabler/icons-react";
import type { ReactElement, ReactNode } from "react";
import { AppIcon, appIconTone } from "./AppIcon";
import { shellAppKey, type ShellAppEntry } from "./appProfile";
import { useWorkspaceAppEntries } from "./useWorkspaceAppEntries";
import {
  closeWorkspaceApp,
  useWorkspaceApp,
  useWorkspaceAppMode,
  type WorkspaceAppMode,
} from "./WorkspaceApps";

export function WorkspaceAppRail({
  onExpand,
  onOpen,
  renderTooltip,
  connectAction,
  leadingAction,
}: {
  onExpand: () => void;
  onOpen: (entry: ShellAppEntry, mode: WorkspaceAppMode) => void;
  connectAction?: ReactNode;
  /** Sits under the expand button, above the apps. */
  leadingAction?: ReactNode;
  renderTooltip: (label: string, control: ReactElement) => ReactNode;
}) {
  const entries = useWorkspaceAppEntries();
  const selected = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const selectedKey = selected ? shellAppKey(selected) : null;
  const controlClass =
    "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-app-region:no-drag]";
  return (
    <nav
      aria-label="Apps"
      data-slot="collapsed-app-rail"
      // The top strip and the divider that starts below it are drawn in index.css by data-slot (see the
      // "traffic lights" note there): this file's utilities are not part of the app's Tailwind content set.
      className="flex h-dvh w-12 shrink-0 flex-col items-center gap-2 bg-sidebar pt-[calc(var(--workspace-topbar-height)+0.5rem)] pb-2"
    >
      {renderTooltip(
        "Expand sidebar",
        <button
          type="button"
          aria-label="Expand sidebar"
          onClick={onExpand}
          className={controlClass}
        >
          <IconLayoutSidebarLeftExpand size={18} stroke={1.7} aria-hidden="true" />
        </button>,
      )}
      {leadingAction}
      {/* Steve 11/4: the icons stay at the bottom, where the expanded sidebar shows them. The
          anchoring and its footer reserve live in index.css (this file's utilities are not part of
          the app's Tailwind content set, so a class here would silently do nothing). */}
      <ul
        data-slot="collapsed-app-rail-list"
        className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto px-2 pt-1 [scrollbar-width:none]"
      >
        {connectAction ? <li>{connectAction}</li> : null}
        {entries.map((entry) => {
          const active = shellAppKey(entry) === selectedKey;
          const tone = appIconTone(entry);
          return (
            <li key={shellAppKey(entry)}>
              {renderTooltip(
                entry.displayName,
                <button
                  type="button"
                  aria-label={entry.displayName}
                  aria-current={active ? "page" : undefined}
                  data-app-id={entry.catalogId ?? entry.appId}
                  data-workspace-id={entry.workspaceId}
                  onClick={() => {
                    if (active) void closeWorkspaceApp();
                    // The rail carries the layout that is showing; it does not decide the saved one, or a session-only
                    // full width (a sidebar click) would be written down the first time any rail icon is used.
                    else onOpen(entry, mode);
                  }}
                  className={[
                    controlClass,
                    active ? "bg-sidebar-row-active text-sidebar-foreground" : null,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="absolute -left-2 h-4 w-0.5 rounded-r-full bg-sidebar-foreground/80"
                    />
                  ) : null}
                  <AppIcon
                    entry={entry}
                    size={17}
                    stroke={active ? 1.9 : 1.7}
                    className={active ? tone.icon : undefined}
                  />
                </button>,
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
