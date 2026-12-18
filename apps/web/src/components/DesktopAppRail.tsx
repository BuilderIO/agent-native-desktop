import { useSidebarAppFilter } from "./launcher/library";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage } from "@t3tools/contracts";
import {
  AppMark,
  LABS_WORKSPACE_ID,
  RAIL_BUTTON_CLASS,
  ShellIcon,
  WorkspaceAppRail,
  shellAppKey,
  type RailChatsDot,
  type ShellAppEntry,
} from "@agent-native/shell";
import { IconApps } from "@tabler/icons-react";
import { Link, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { openAppWithChat } from "../appChatStore";
import { AlwaysOnRailButton } from "./alwaysOn/AlwaysOnShell";
import { useLauncherPreview } from "../lib/appLauncher";
import { prepareLauncherHome } from "../hooks/useNavigateToLauncher";
import { HouseIcon } from "lucide-react";
import { ModsNavigation } from "./mods/ModsNavigation";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { resolveThreadActionProjectRef } from "../lib/chatThreadActions";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "./Sidebar.logic";
import { Button } from "./ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "./ui/combobox";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** A running chat shows the live dot; otherwise a finished chat nobody has opened shows unread. */
function useChatsDot(): RailChatsDot {
  const threads = useQuietThreadShells();
  const lastVisited = useUiStateStore((state) => state.threadLastVisitedAtById);
  let unread = false;
  for (const thread of threads) {
    if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, lastVisited[key]);
    const status = resolveSidebarRowStatus({ ...thread, lastVisitedAt });
    if (status === "working" || status === "preparing") return "live";
    if (!unread && hasUnseenCompletion({ ...thread, lastVisitedAt })) unread = true;
  }
  return unread ? "unread" : null;
}

const renderTooltip = (label: string, control: ReactElement) => (
  <Tooltip>
    <TooltipTrigger render={control} />
    <TooltipPopup side="right" role="tooltip">
      {label}
    </TooltipPopup>
  </Tooltip>
);

export function DesktopRailAppPicker({
  entries,
  onSelect,
}: {
  readonly entries: readonly ShellAppEntry[];
  readonly onSelect: (entry: ShellAppEntry) => void;
}) {
  const gt = useGT();
  const label = gt("Apps");
  const searchLabel = gt("Search apps");
  const uniqueEntries = new Map<string, ShellAppEntry>();
  for (const entry of entries) {
    const key = shellAppKey(entry);
    if (!uniqueEntries.has(key)) uniqueEntries.set(key, entry);
  }

  return (
    <Combobox<ShellAppEntry>
      items={[...uniqueEntries.values()]}
      itemToStringLabel={(entry) =>
        `${workspaceAppName(entry)} ${entry.displayName} ${entry.workspaceId === LABS_WORKSPACE_ID ? label : entry.workspaceName}`
      }
      itemToStringValue={shellAppKey}
      autoHighlight
      value={null}
      onValueChange={(entry) => {
        if (entry) onSelect(entry);
      }}
    >
      {renderTooltip(
        label,
        <ComboboxTrigger
          aria-label={label}
          render={<Button size="icon-lg" variant="ghost-muted" />}
        >
          <ShellIcon icon={IconApps} size={16} />
        </ComboboxTrigger>,
      )}
      <ComboboxPopup aria-label={label} side="right" align="start" sideOffset={12} className="w-64">
        <ComboboxSearchInput autoFocus aria-label={searchLabel} placeholder={searchLabel} />
        <ComboboxEmpty>{gt("No results found.")}</ComboboxEmpty>
        <ComboboxList>
          {(entry: ShellAppEntry) => (
            <ComboboxItem key={shellAppKey(entry)} value={entry}>
              <AppMark entry={entry} size={22} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{workspaceAppName(entry)}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {entry.workspaceId === LABS_WORKSPACE_ID ? label : entry.workspaceName}
                </span>
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** Runs once the expanded sidebar has rendered, so its search field and chat list exist. */
const afterExpand = (run: () => void) => requestAnimationFrame(() => requestAnimationFrame(run));

/** The collapsed sidebar on desktop (ENG-14725, ref/11). Actions reuse the sidebar's own commands. */
export function DesktopAppRail({ onExpand }: { readonly onExpand: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const launcherPreview = useLauncherPreview();
  const home = gt("Home", { $context: "the home screen" });
  const context = useHandleNewThread();
  const chatsDot = useChatsDot();
  const includeApp = useSidebarAppFilter();
  const setChatsSectionCollapsed = useUiStateStore((state) => state.setChatsSectionCollapsed);
  return (
    <WorkspaceAppRail
      includeApp={includeApp}
      onOpen={(entry) =>
        void openAppWithChat({
          entry,
          router,
          projectRef: resolveThreadActionProjectRef({
            ...context,
            activeThread: context.activeThread ?? undefined,
          }),
          handleNewThread: context.handleNewThread,
        })
      }
      onNewChat={() => dispatchMenuAction("chat.new")}
      onSearch={() => {
        onExpand();
        afterExpand(() =>
          document
            .querySelector<HTMLInputElement>('[data-app-sidebar] input[type="search"]')
            ?.focus(),
        );
      }}
      onChats={() => {
        onExpand();
        setChatsSectionCollapsed(false);
        afterExpand(() =>
          document.getElementById("sidebar-chats-list")?.scrollIntoView({ block: "start" }),
        );
      }}
      onSettings={() => dispatchMenuAction("open-settings")}
      chatsDot={chatsDot}
      extraActions={
        <>
          {launcherPreview
            ? renderTooltip(
                home,
                <Link
                  to="/"
                  search={{}}
                  aria-label={home}
                  className={RAIL_BUTTON_CLASS}
                  onClick={prepareLauncherHome}
                >
                  <HouseIcon aria-hidden="true" className="size-[17px]" />
                </Link>,
              )
            : null}
          <AlwaysOnRailButton renderTooltip={renderTooltip} className={RAIL_BUTTON_CLASS} />
          <ModsNavigation renderTooltip={renderTooltip} className={RAIL_BUTTON_CLASS} />
        </>
      }
      renderAppPicker={(entries, onSelect) => (
        <DesktopRailAppPicker entries={entries} onSelect={onSelect} />
      )}
      renderTooltip={renderTooltip}
      labels={{
        newChat: gt("New chat"),
        search: gt("Search", { $context: "search field placeholder" }),
        searchTooltip: gt("Search", { $context: "search field placeholder" }),
        chats: gt("Chats"),
        settings: gt("Settings"),
        app: (entry) =>
          gt("{app} · {workspace}", {
            app: workspaceAppName(entry),
            workspace: entry.workspaceId === LABS_WORKSPACE_ID ? gt("Apps") : entry.workspaceName,
          }),
      }}
    />
  );
}
