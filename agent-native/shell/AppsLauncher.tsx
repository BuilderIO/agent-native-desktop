import { workspaceAppName } from "./appNames";
import { IconPin, IconSettings } from "@tabler/icons-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { AppMark } from "./AppIcon";
import { ShellIcon } from "./icons";
import { useWorkspaceAppTooltip } from "./WorkspaceApps";

import {
  LABS_WORKSPACE_ID,
  shellAppKey,
  type ConnectedWorkspace,
  type ShellAppEntry,
} from "./appProfile";
import { PINNED_GROUP_ID, groupWorkspaceApps } from "./workspaceAppGroups";

export interface AppsLauncherLabels {
  readonly heading: ReactNode;
  readonly builtInApps?: string;
  readonly pinned: ReactNode;
  /** A workspace whose apps are all in Pinned. */
  readonly allPinned: ReactNode;
  /** A connected workspace that serves no apps. */
  readonly noApps: ReactNode;
  readonly pin: (entry: ShellAppEntry) => string;
  readonly unpin: (entry: ShellAppEntry) => string;
  readonly pinTooltip: string;
  readonly unpinTooltip: string;
  readonly manage: (workspaceName: string) => string;
  readonly manageTooltip: string;
  readonly searchPlaceholder: string;
  readonly showAll: (count: number) => string;
  readonly showLess: string;
}

export interface AppsLauncherProps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly className?: string;
  /** Pin keys in pin order (`getPinnedAppKeys`). */
  readonly pins?: readonly string[];
  /** Connected workspaces in connection order, so one with no apps still gets its group. */
  readonly connected?: readonly ConnectedWorkspace[];
  readonly renderSearchInput: (props: {
    readonly label: string;
    readonly value: string;
    readonly onValueChange: (value: string) => void;
  }) => ReactNode;
  readonly renderBadge?: (entry: ShellAppEntry) => ReactNode;
  readonly onTogglePin?: (entry: ShellAppEntry) => void;
  readonly onManageWorkspace?: ((workspaceId: string) => void) | undefined;
  readonly labels: AppsLauncherLabels;
}

export const COLLAPSED_APP_COUNT = 8;

export function AppsLauncher({
  entries,
  onOpen,
  className,
  pins = [],
  connected = [],
  onTogglePin,
  onManageWorkspace,
  renderSearchInput,
  renderBadge,
  labels,
}: AppsLauncherProps) {
  const tooltip = useWorkspaceAppTooltip();
  const rootRef = useRef<HTMLDivElement>(null);
  // A toggled tile moves between groups and remounts, so its pin takes focus back after the move.
  const refocusKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = refocusKey.current;
    if (!key) return;
    const pin = rootRef.current?.querySelector<HTMLElement>(`[data-pin-key="${CSS.escape(key)}"]`);
    if (pin && pin !== document.activeElement) pin.focus();
  });
  const groups = groupWorkspaceApps(entries, pins, connected, labels.builtInApps);
  const [query, setQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const searching = query.trim().length > 0;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (groups.length === 0) return null;
  return (
    <div
      ref={rootRef}
      className={["flex w-full flex-col", className].filter(Boolean).join(" ")}
      data-slot="apps-launcher"
    >
      <div className="mt-10 mb-0.5 flex items-center justify-between gap-3 ps-2">
        <h2 className="min-w-0 truncate text-[17px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
          {labels.heading}
        </h2>
        {entries.length > 8 ? (
          <div className="w-56 max-w-[65%] shrink-0">
            {renderSearchInput({
              label: labels.searchPlaceholder,
              value: query,
              onValueChange: setQuery,
            })}
          </div>
        ) : null}
      </div>
      {groups.map((group) => {
        const filteredEntries = searching
          ? group.entries.filter((entry) => {
              const workspaceName =
                entry.workspaceId === LABS_WORKSPACE_ID
                  ? (labels.builtInApps ?? entry.workspaceName)
                  : entry.workspaceName;
              return `${workspaceAppName(entry)} ${entry.displayName} ${workspaceName}`
                .toLocaleLowerCase()
                .includes(normalizedQuery);
            })
          : group.entries;
        if (searching && filteredEntries.length === 0) return null;
        const expandable = !searching && filteredEntries.length > COLLAPSED_APP_COUNT;
        const expanded = expandedGroups.has(group.id);
        const showLabel =
          groups.length > 1 || group.workspace?.name !== labels.heading || onManageWorkspace;
        const visibleEntries =
          expandable && !expanded ? filteredEntries.slice(0, COLLAPSED_APP_COUNT) : filteredEntries;
        return (
          <section key={group.id} data-workspace-group={group.id}>
            {showLabel ? (
              <div className="mt-4 mb-1 ml-2 flex h-5 items-center justify-between gap-2 text-[11px] font-[550] text-faint">
                <span className="min-w-0 truncate">{group.workspace?.name ?? labels.pinned}</span>
                {group.workspace && onManageWorkspace
                  ? tooltip(
                      labels.manageTooltip,
                      <button
                        type="button"
                        aria-label={labels.manage(group.workspace.name)}
                        onClick={() => onManageWorkspace(group.id)}
                        className="flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-faint transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                      >
                        <ShellIcon icon={IconSettings} size={12} />
                      </button>,
                    )
                  : null}
              </div>
            ) : null}
            {group.entries.length === 0 ? (
              <p className="px-[18px] py-3.5 text-xs text-faint">
                {group.workspace?.appCount ? labels.allPinned : labels.noApps}
              </p>
            ) : (
              <ul
                className="grid grid-cols-3 gap-x-2 gap-y-0.5 max-[900px]:grid-cols-1"
                role="list"
              >
                {visibleEntries.map((entry) => {
                  const key = shellAppKey(entry);
                  const pinned = group.id === PINNED_GROUP_ID;
                  const nameId = `app-tile-name-${key}`;
                  const descriptionId = `app-tile-description-${key}`;
                  return (
                    <li
                      key={key}
                      data-slot="app-tile"
                      className="group/app-tile relative rounded-[10px] transition-colors hover:bg-hover"
                    >
                      <button
                        type="button"
                        data-app-id={entry.catalogId ?? entry.appId}
                        data-workspace-id={entry.workspaceId}
                        aria-labelledby={nameId}
                        aria-describedby={entry.description ? descriptionId : undefined}
                        onClick={() => onOpen(entry)}
                        className="flex h-14 w-full min-w-0 cursor-pointer items-center gap-3 rounded-[10px] pr-10 pl-2 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                      >
                        <AppMark entry={entry} size={28} />
                        <span className="flex min-w-0 flex-1 flex-col gap-px">
                          <span
                            id={nameId}
                            className="truncate text-[13px] font-[550] text-foreground"
                          >
                            {workspaceAppName(entry)}
                          </span>
                          {entry.description ? (
                            <span
                              id={descriptionId}
                              className="truncate text-xs text-muted-foreground"
                            >
                              {entry.description}
                            </span>
                          ) : null}
                        </span>
                        {renderBadge?.(entry)}
                      </button>
                      {onTogglePin
                        ? tooltip(
                            pinned ? labels.unpinTooltip : labels.pinTooltip,
                            <button
                              type="button"
                              data-pin-key={key}
                              aria-pressed={pinned}
                              aria-label={pinned ? labels.unpin(entry) : labels.pin(entry)}
                              onClick={() => {
                                refocusKey.current = key;
                                onTogglePin(entry);
                                requestAnimationFrame(() => {
                                  if (refocusKey.current === key) refocusKey.current = null;
                                });
                              }}
                              className={[
                                "absolute top-3.5 right-2 flex size-7 cursor-pointer items-center justify-center rounded-[7px] transition-[opacity,color,background-color] hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand",
                                pinned
                                  ? "text-foreground opacity-100"
                                  : "text-faint opacity-0 group-focus-within/app-tile:opacity-100 group-hover/app-tile:opacity-100",
                              ].join(" ")}
                            >
                              <ShellIcon
                                icon={IconPin}
                                size={14}
                                fill={pinned ? "currentColor" : "none"}
                              />
                            </button>,
                          )
                        : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {expandable ? (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() =>
                  setExpandedGroups((previous) => {
                    const next = new Set(previous);
                    if (expanded) next.delete(group.id);
                    else next.add(group.id);
                    return next;
                  })
                }
                className="mt-2 ml-2 cursor-pointer text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              >
                {expanded ? labels.showLess : labels.showAll(filteredEntries.length)}
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
