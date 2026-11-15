import { useEffect } from "react";

import {
  AGENT_NATIVE_ENVIRONMENT_ID,
  startNewAgentNativeChat,
  useActiveAgentNativeThread,
} from "../agent-native-chat/chatBackend";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { reduceNavigation, type NavEvent, type NavMode } from "./appNavigation";
import { pagerProgress } from "./appPager";
import { setAppSurfaceVisible } from "./appViewSurface";
import { closeCompanion, companionKey, setCompanionMode, useCompanion } from "./companionStore";

/**
 * The phone's chat / app / Apps grid places for the open Agent Native chat. The Chats and Apps
 * tabs and the chat bar send events through `reduceNavigation`; this applies the result to the
 * tab selection and to the chat's app.
 */
export function useAppNavigation() {
  const workspace = useWorkspaceTabs();
  const selectTab = useSelectWorkspaceTab();
  const threadId = useActiveAgentNativeThread();
  const key = companionKey(AGENT_NATIVE_ENVIRONMENT_ID, threadId);
  const companion = useCompanion(key);
  const settingsOpen = workspace?.settingsOpen ?? false;
  const tab = workspace?.state.selectedTab;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the live app layer is shown only on the chat's tab; the frozen thread screen cannot hide it itself
  useEffect(() => setAppSurfaceVisible(tab === "threads" && !settingsOpen), [tab, settingsOpen]);
  const mode: NavMode = tab === "apps" ? "grid" : companion?.mode === "app" ? "app" : "chat";

  const dispatch = (event: NavEvent) => {
    // From Settings a tab tap just leaves it, for the chat or the grid, never a new chat.
    if (settingsOpen && event.type === "tab") {
      if (event.tab === "apps") selectTab("apps");
      else {
        if (companion) setCompanionMode(key, "chat");
        selectTab("threads");
      }
      return;
    }
    const result = reduceNavigation({ mode, hasApp: companion !== null }, event);
    if (result.newChat) {
      closeCompanion(key);
      startNewAgentNativeChat();
      return;
    }
    if (result.state.mode === "grid") {
      if (tab !== "apps") selectTab("apps");
      return;
    }
    if (companion) {
      setCompanionMode(key, result.state.mode);
      // Native tab changes animate the whole page; the retained pager must already be at its destination.
      if (tab !== "threads") pagerProgress(key).set(result.state.mode === "chat" ? 1 : 0);
    }
    if (tab !== "threads") selectTab("threads");
  };

  return {
    mode,
    dispatch,
    /** The tab that looks selected: the app counts as Apps, the chat as Chats. */
    selectedTab: mode === "chat" ? "threads" : "apps",
  };
}
