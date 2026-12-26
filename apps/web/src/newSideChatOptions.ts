import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { appLaunchTab, readAppLaunch, rememberAppLaunch } from "./appChatStore";
import { addChatSidebarTab } from "./chatSidebarTabs";
import { copyTabsForNewChat, useLauncherThreads } from "./launcherThreadTabs";

/** New-chat options for a chat beside an app: it keeps the app tabs and joins the chat tabs. */
export function newSideChatOptions(fromKey: string | null, environmentId: EnvironmentId) {
  const copy = copyTabsForNewChat(fromKey, environmentId);
  // A secondary tab can have focus without owning the conversation.
  const launch =
    fromKey && parseScopedThreadKey(fromKey)?.environmentId === environmentId
      ? readAppLaunch(fromKey)
      : undefined;
  return {
    onFreshDraft(threadId: ThreadId) {
      if ("onFreshDraft" in copy) copy.onFreshDraft(threadId);
      if (!fromKey) return;
      const key = scopedThreadKey({ environmentId, threadId });
      if (launch && useLauncherThreads.getState().get(key)?.tabs.includes(appLaunchTab(launch))) {
        rememberAppLaunch(key, launch);
      }
      addChatSidebarTab(fromKey, key);
    },
  };
}
