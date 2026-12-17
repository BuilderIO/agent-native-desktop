import { workspaceAppName } from "./appNames";
import {
  IconChevronDown,
  IconChevronRight,
  IconPin,
  IconPinFilled,
  IconSettings,
} from "@tabler/icons-react";
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import { AppMark } from "./AppIcon";
import { shellAppKey, type ShellAppEntry } from "./appProfile";
import { ShellIcon } from "./icons";
import { SidebarSectionTitle } from "./SidebarSectionTitle";
import { PINNED_GROUP_ID, type WorkspaceAppGroup } from "./workspaceAppGroups";

export interface SidebarAppsLabels {
  readonly apps: string;
  readonly pinned: string;
  /** Tooltip on the Pinned group title. */
  readonly pinnedHint: string;
  readonly pin: (entry: ShellAppEntry) => string;
  readonly unpin: (entry: ShellAppEntry) => string;
  readonly pinTooltip: string;
  readonly unpinTooltip: string;
  readonly manage: (workspaceName: string) => string;
  readonly manageTooltip: string;
  readonly noApps: string;
}

export interface SidebarAppsProps {
  readonly groups: readonly WorkspaceAppGroup[];
  readonly labels: SidebarAppsLabels;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly isPinned: (entry: ShellAppEntry) => boolean;
  readonly onTogglePin: (entry: ShellAppEntry) => void;
  readonly onManageWorkspace?: ((workspaceId: string) => void) | undefined;
  readonly renderTooltip: (label: string, control: ReactElement) => ReactNode;
  /** The Apps "+" control, a menu trigger owned by the host. */
  readonly addAction?: ReactNode;
  readonly selectedKey?: string | null;
  readonly collapsed?: boolean;
  readonly onCollapsedChange?: (collapsed: boolean) => void;
  readonly renderBadge?: (entry: ShellAppEntry) => ReactNode;
  /** A second hover action beside the pin, such as a custom app's menu. */
  readonly renderAction?: (entry: ShellAppEntry) => ReactNode;
  /** A built-in row after the workspace groups, such as the browser. */
  readonly trailingRow?: ReactNode;
  readonly className?: string;
}

/** A two-line menu row's text: title, then an 11px faint line under it (ref/08). */
export function MenuItemText({
  title,
  detail,
}: {
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <span className="flex min-w-0 flex-col py-1">
      <span>{title}</span>
      <small className="text-[11px] font-[450] text-faint">{detail}</small>
    </span>
  );
}

const iconButton =
  "flex shrink-0 cursor-pointer items-center justify-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand";

/** The sidebar's Apps section: Pinned, then each workspace, with fold, pin and manage controls. */
export function SidebarApps({
  groups,
  labels,
  onOpen,
  isPinned,
  onTogglePin,
  onManageWorkspace,
  renderTooltip,
  addAction,
  selectedKey = null,
  collapsed = false,
  onCollapsedChange,
  renderBadge,
  renderAction,
  trailingRow,
  className,
}: SidebarAppsProps) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  // Scrolls the DOM to the app the pane selected elsewhere.
  useEffect(() => {
    if (!selectedKey || collapsed) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [collapsed, selectedKey]);
  const toggleGroup = (id: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section
      data-slot="app-catalog"
      aria-label={labels.apps}
      className={["flex min-h-0 flex-col pb-2", className].filter(Boolean).join(" ")}
    >
      <SidebarSectionTitle
        label={labels.apps}
        listId={listId}
        collapsed={collapsed}
        onCollapsedChange={(next) => onCollapsedChange?.(next)}
        action={addAction}
      />
      <div
        ref={listRef}
        id={listId}
        hidden={collapsed || undefined}
        className="flex max-h-[35vh] min-h-0 flex-col gap-px overflow-y-auto overscroll-contain px-2 [scrollbar-width:none]"
      >
        {collapsed
          ? null
          : groups.map((group) => {
              if (group.entries.length === 0 && group.workspace && group.workspace.appCount > 0) {
                return null;
              }
              const isFolded = folded.has(group.id);
              const isPinnedGroup = group.id === PINNED_GROUP_ID;
              const name = isPinnedGroup ? labels.pinned : group.workspace!.name;
              const count = group.entries.length;
              // A lone group named like the section would print the same title twice.
              const untitled = groups.length === 1 && name === labels.apps;
              return (
                <div key={group.id} role="group" aria-label={name} data-workspace-group={group.id}>
                  {untitled ? null : (
                    <div className="group/ws relative flex h-7 items-center gap-1 rounded-lg pr-2.5 pl-3 text-[11px] font-[550] text-sidebar-muted-foreground hover:bg-hover">
                      {renderTooltip(
                        isPinnedGroup ? labels.pinnedHint : group.workspace!.address,
                        <button
                          type="button"
                          aria-expanded={!isFolded}
                          onClick={() => toggleGroup(group.id)}
                          className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-[5px] transition-colors hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                        >
                          <ShellIcon
                            icon={isFolded ? IconChevronRight : IconChevronDown}
                            size={12}
                            className="text-faint"
                          />
                          <span className="truncate">{name}</span>
                        </button>,
                      )}
                      <span
                        className={[
                          "ml-auto text-[11px] font-[450] text-faint tabular-nums",
                          isPinnedGroup || !onManageWorkspace
                            ? null
                            : "group-hover/ws:invisible group-focus-within/ws:invisible",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                      >
                        {count > 0 ? count : null}
                      </span>
                      {isPinnedGroup || !onManageWorkspace
                        ? null
                        : renderTooltip(
                            labels.manageTooltip,
                            <button
                              type="button"
                              aria-label={labels.manage(name)}
                              onClick={() => onManageWorkspace(group.id)}
                              className={[
                                iconButton,
                                "absolute top-1 right-1.5 size-5 rounded-[5px] text-faint opacity-0 hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/ws:opacity-100 group-focus-within/ws:opacity-100",
                              ].join(" ")}
                            >
                              <ShellIcon icon={IconSettings} size={12} />
                            </button>,
                          )}
                    </div>
                  )}
                  {isFolded && !untitled ? null : count === 0 ? (
                    <p className="pt-1 pr-[18px] pb-2 pl-10 text-xs text-faint">{labels.noApps}</p>
                  ) : (
                    <ul className="flex flex-col gap-px" role="list">
                      {group.entries.map((entry) => (
                        <SidebarAppRow
                          key={shellAppKey(entry)}
                          entry={entry}
                          labels={labels}
                          selected={selectedKey === shellAppKey(entry)}
                          pinned={isPinned(entry)}
                          onOpen={onOpen}
                          onTogglePin={onTogglePin}
                          renderTooltip={renderTooltip}
                          badge={renderBadge?.(entry)}
                          action={renderAction?.(entry)}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
        {collapsed ? null : trailingRow}
      </div>
    </section>
  );
}

function SidebarAppRow({
  entry,
  labels,
  selected,
  pinned,
  onOpen,
  onTogglePin,
  renderTooltip,
  badge,
  action,
}: {
  readonly entry: ShellAppEntry;
  readonly labels: SidebarAppsLabels;
  readonly selected: boolean;
  readonly pinned: boolean;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly onTogglePin: (entry: ShellAppEntry) => void;
  readonly renderTooltip: (label: string, control: ReactElement) => ReactNode;
  readonly badge: ReactNode;
  readonly action: ReactNode;
}) {
  return (
    <li
      data-slot="app-row"
      data-selected={selected ? "true" : undefined}
      className="group/app relative select-none [-webkit-touch-callout:none]"
    >
      <button
        type="button"
        data-app-id={entry.catalogId ?? entry.appId}
        data-workspace-id={entry.workspaceId}
        aria-current={selected ? "page" : undefined}
        onClick={() => onOpen(entry)}
        className={[
          "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg pr-9 pl-2.5 text-left text-[13px] whitespace-nowrap text-sidebar-foreground transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand",
          selected ? "bg-sidebar-row-active font-[550]" : "group-hover/app:bg-hover",
          action ? "group-hover/app:pr-16 group-focus-within/app:pr-16" : null,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <AppMark entry={entry} size={18} />
        <span className="min-w-0 flex-1 truncate">{workspaceAppName(entry)}</span>
        {badge}
      </button>
      {action ? (
        <div
          data-slot="app-row-action"
          className="absolute top-0.5 right-8 flex items-center opacity-0 transition-opacity group-hover/app:opacity-100 group-focus-within/app:opacity-100 has-[[aria-expanded=true]]:opacity-100"
        >
          {action}
        </div>
      ) : null}
      {renderTooltip(
        pinned ? labels.unpinTooltip : labels.pinTooltip,
        <button
          type="button"
          aria-label={pinned ? labels.unpin(entry) : labels.pin(entry)}
          aria-pressed={pinned}
          onClick={() => onTogglePin(entry)}
          className={[
            iconButton,
            "absolute top-0.5 right-1 size-7 rounded-[7px] hover:bg-hover hover:text-sidebar-foreground",
            pinned
              ? "text-side-icon"
              : "text-side-icon opacity-0 focus-visible:opacity-100 group-hover/app:opacity-100 group-focus-within/app:opacity-100",
          ].join(" ")}
        >
          <ShellIcon icon={pinned ? IconPinFilled : IconPin} size={14} />
        </button>,
      )}
    </li>
  );
}
