import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage } from "@t3tools/contracts";
import { RAIL_BUTTON_CLASS, WorkspaceAppRail, type RailChatsDot } from "@agent-native/shell";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { openAppWithChat } from "../appChatStore";
import { AlwaysOnRailButton } from "./alwaysOn/AlwaysOnShell";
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

/** Runs once the expanded sidebar has rendered, so its search field and chat list exist. */
const afterExpand = (run: () => void) => requestAnimationFrame(() => requestAnimationFrame(run));

/** The collapsed sidebar on desktop (ENG-14725, ref/11). Actions reuse the sidebar's own commands. */
export function DesktopAppRail({ onExpand }: { readonly onExpand: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const context = useHandleNewThread();
  const chatsDot = useChatsDot();
  const setChatsSectionCollapsed = useUiStateStore((state) => state.setChatsSectionCollapsed);
  return (
    <WorkspaceAppRail
      onExpand={onExpand}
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
      onUsage={() => void router.navigate({ to: "/usage" })}
      chatsDot={chatsDot}
      extraActions={
        <>
          <AlwaysOnRailButton renderTooltip={renderTooltip} className={RAIL_BUTTON_CLASS} />
          <ModsNavigation renderTooltip={renderTooltip} className={RAIL_BUTTON_CLASS} />
        </>
      }
      renderTooltip={renderTooltip}
      labels={{
        expand: gt("Expand sidebar"),
        newChat: gt("New chat"),
        search: gt("Search", { $context: "search field placeholder" }),
        searchTooltip: gt("Search", { $context: "search field placeholder" }),
        chats: gt("Chats"),
        settings: gt("Settings"),
        usage: gt("Usage"),
        app: (entry) =>
          gt("{app} · {workspace}", { app: entry.displayName, workspace: entry.workspaceName }),
      }}
    />
  );
}
