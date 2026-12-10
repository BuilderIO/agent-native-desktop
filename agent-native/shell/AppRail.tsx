import {
  IconChartBar,
  IconLayoutSidebarLeftExpand,
  IconMessage,
  IconPlus,
  IconSearch,
  IconSettings,
  type TablerIcon,
} from "@tabler/icons-react";
import { Fragment, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

import { AppMark } from "./AppIcon";
import { shellAppKey, type ShellAppEntry } from "./appProfile";
import { ShellIcon } from "./icons";
import { PINNED_GROUP_ID, useWorkspaceAppGroups } from "./workspaceAppGroups";
import {
  closeWorkspaceApp,
  useWorkspaceApp,
  useWorkspaceAppMode,
  type WorkspaceAppMode,
} from "./WorkspaceApps";

export interface WorkspaceAppRailLabels {
  readonly expand: string;
  readonly newChat: string;
  readonly search: string;
  /** Tooltip on Search, e.g. "Search  ⌘K". */
  readonly searchTooltip: string;
  readonly chats: string;
  readonly settings: string;
  readonly usage: string;
  /** Tooltip on an app mark, e.g. "Mail · Labs". */
  readonly app: (entry: ShellAppEntry) => string;
}

const DEFAULT_LABELS: WorkspaceAppRailLabels = {
  expand: "Expand sidebar",
  newChat: "New chat",
  search: "Search",
  searchTooltip: "Search",
  chats: "Chats",
  settings: "Settings",
  usage: "Usage",
  app: (entry) => `${entry.displayName} · ${entry.workspaceName}`,
};

/** Live wins over unread, as on the expanded list's rows. */
export type RailChatsDot = "live" | "unread" | null;

/** The rail's 36px button; hosts pass it to the actions they add through `extraActions`. */
export const RAIL_BUTTON_CLASS =
  "relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[9px] text-side-icon transition-colors hover:bg-hover hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground [-webkit-app-region:no-drag]";
const railButton = RAIL_BUTTON_CLASS;
// 2px tolerance: fractional scroll positions never quite reach the end on zoomed displays.
const END_TOLERANCE_PX = 2;
const hasMoreBelow = (list: HTMLElement | null) =>
  list !== null && list.scrollTop + list.clientHeight < list.scrollHeight - END_TOLERANCE_PX;

/** The collapsed sidebar: a 56px column of sidebar actions and app marks. */
export function WorkspaceAppRail({
  onExpand,
  onOpen,
  onNewChat,
  onSearch,
  onChats,
  onSettings,
  onUsage,
  chatsDot = null,
  extraActions,
  renderAppPicker,
  labels = DEFAULT_LABELS,
  renderTooltip,
}: {
  onExpand: () => void;
  onOpen: (entry: ShellAppEntry, mode: WorkspaceAppMode) => void;
  onNewChat?: () => void;
  onSearch?: () => void;
  onChats?: () => void;
  onSettings?: () => void;
  onUsage?: () => void;
  chatsDot?: RailChatsDot;
  /** Host actions after Search in the top group, styled with `RAIL_BUTTON_CLASS`. */
  extraActions?: ReactNode;
  /** Hosts with a picker keep pinned apps and the active app in the rail. */
  renderAppPicker?: (
    entries: readonly ShellAppEntry[],
    onSelect: (entry: ShellAppEntry) => void,
  ) => ReactNode;
  labels?: WorkspaceAppRailLabels;
  renderTooltip: (label: string, control: ReactElement) => ReactNode;
}) {
  const groups = useWorkspaceAppGroups();
  const selected = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const selectedKey = selected ? shellAppKey(selected) : null;
  const listRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const measure = () => setMoreBelow(hasMoreBelow(listRef.current));
  const pinnedEntries = groups.find((group) => group.id === PINNED_GROUP_ID)?.entries ?? [];
  const railEntries =
    selected && !pinnedEntries.some((entry) => shellAppKey(entry) === selectedKey)
      ? [...pinnedEntries, selected]
      : pinnedEntries;
  const railGroups = renderAppPicker
    ? [{ id: PINNED_GROUP_ID, workspace: null, entries: railEntries }]
    : groups;
  const appCount = railGroups.reduce((count, group) => count + group.entries.length, 0);
  // Re-reads the list's scroll extent from the DOM when the apps or the window size change.
  useEffect(() => {
    const list = listRef.current;
    const update = () => setMoreBelow(appCount > 0 && hasMoreBelow(list));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [appCount]);

  const action = (label: string, icon: TablerIcon, onClick?: () => void, extra?: ReactNode) =>
    renderTooltip(
      label,
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        disabled={!onClick}
        className={`${railButton} disabled:pointer-events-none disabled:opacity-40`}
      >
        <ShellIcon icon={icon} size={16} />
        {extra}
      </button>,
    );
  const rule = <span aria-hidden="true" className="my-1.5 h-px w-6 shrink-0 bg-hairline" />;
  const visibleGroups = railGroups.filter((group) => group.entries.length > 0);
  const selectApp = (entry: ShellAppEntry) => {
    if (shellAppKey(entry) === selectedKey) void closeWorkspaceApp();
    // Carry the current layout without persisting a session-only layout change.
    else onOpen(entry, mode);
  };

  return (
    <nav
      aria-label="Apps"
      data-slot="collapsed-app-rail"
      className="flex h-dvh w-14 shrink-0 flex-col items-center gap-1 bg-sidebar pt-(--workspace-topbar-height) pb-2"
    >
      {renderTooltip(
        labels.expand,
        <button type="button" aria-label={labels.expand} onClick={onExpand} className={railButton}>
          <ShellIcon icon={IconLayoutSidebarLeftExpand} size={16} />
        </button>,
      )}
      <div className="flex flex-col items-center gap-0.5">
        {action(labels.newChat, IconPlus, onNewChat)}
        {renderTooltip(
          labels.searchTooltip,
          <button
            type="button"
            aria-label={labels.search}
            onClick={onSearch}
            disabled={!onSearch}
            className={`${railButton} disabled:pointer-events-none disabled:opacity-40`}
          >
            <ShellIcon icon={IconSearch} size={16} />
          </button>,
        )}
        {extraActions}
      </div>
      {rule}
      {action(
        labels.chats,
        IconMessage,
        onChats,
        chatsDot ? (
          <span
            aria-hidden="true"
            data-chats-dot={chatsDot}
            className={
              chatsDot === "live"
                ? "absolute top-1.5 right-1.5 size-1.5 rounded-full bg-working shadow-[0_0_0_2px_var(--sidebar)]"
                : "absolute top-[7px] right-[7px] size-[5px] rounded-full bg-sidebar-foreground/85 shadow-[0_0_0_2px_var(--sidebar)]"
            }
          />
        ) : null,
      )}
      <div className="mt-auto flex min-h-0 w-full flex-col items-center gap-1">
        {visibleGroups.length || renderAppPicker ? rule : null}
        <div
          ref={listRef}
          data-slot="collapsed-app-rail-apps"
          data-more-below={moreBelow || undefined}
          onScroll={measure}
          className="flex min-h-0 w-full flex-col items-center gap-0.5 overflow-y-auto [scrollbar-width:none] data-more-below:[mask-image:linear-gradient(to_bottom,#000_calc(100%-48px),transparent)]"
        >
          {visibleGroups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className="mx-auto my-1 h-px w-4 shrink-0 bg-hairline opacity-70"
                />
              ) : null}
              <ul
                aria-label={group.id === PINNED_GROUP_ID ? undefined : group.workspace!.name}
                className="flex flex-col items-center gap-0.5"
              >
                {group.entries.map((entry) => {
                  const active = shellAppKey(entry) === selectedKey;
                  const muted = Boolean(renderAppPicker) && !active;
                  return (
                    <li key={shellAppKey(entry)}>
                      {renderTooltip(
                        labels.app(entry),
                        <button
                          type="button"
                          aria-label={entry.displayName}
                          aria-current={active ? "page" : undefined}
                          data-app-id={entry.catalogId ?? entry.appId}
                          data-workspace-id={entry.workspaceId}
                          onClick={() => selectApp(entry)}
                          className={[railButton, active ? "bg-sidebar-row-active" : null]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <AppMark
                            entry={entry}
                            size={22}
                            framed={!muted}
                            className={muted ? "grayscale" : undefined}
                          />
                        </button>,
                      )}
                    </li>
                  );
                })}
              </ul>
            </Fragment>
          ))}
        </div>
        {renderAppPicker?.(
          groups.flatMap((group) => group.entries),
          selectApp,
        )}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-0.5 pt-1">
        {action(labels.settings, IconSettings, onSettings)}
        {action(labels.usage, IconChartBar, onUsage)}
      </div>
    </nav>
  );
}
