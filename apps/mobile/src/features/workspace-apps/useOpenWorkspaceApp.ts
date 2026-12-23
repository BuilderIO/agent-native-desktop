import { compactAppName } from "@agent-native/shell/appNames";
import { useWorkspaceState } from "../../state/workspace";
import {
  AGENT_NATIVE_ENVIRONMENT_ID,
  setActiveAgentNativeThread,
  setChatBackend,
  startNewAgentNativeChat,
  useChatBackend,
  usesPhoneChatShell,
} from "../agent-native-chat/chatBackend";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { newThreadId } from "../agent-native-chat/session";
import { companionKey, showCompanion, setPendingApp } from "./companionStore";
import { beginLaunch } from "./launchTimings";
import type { CatalogApp } from "./mobileApps";
import { appViewPool } from "./warmRuntime";

/** Opens a workspace app beside a new chat, on a server thread when one is connected. */
export function useOpenWorkspaceApp() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const chatBackend = useChatBackend();
  const { state } = useWorkspaceState();
  return (app: CatalogApp) => {
    if (app.editor || usesPhoneChatShell()) {
      if (!app.editor) {
        beginLaunch(app.baseUrl);
        appViewPool.prepare(app.baseUrl);
      }
      const threadId = newThreadId();
      showCompanion(companionKey(AGENT_NATIVE_ENVIRONMENT_ID, threadId), {
        ...app,
        name: compactAppName(app.name, app.workspaceId),
        url: app.baseUrl,
      });
      setActiveAgentNativeThread(threadId);
      selectTab("threads", { fresh: true });
      return;
    }
    beginLaunch(app.baseUrl);
    appViewPool.prepare(app.baseUrl);
    setPendingApp(app);
    if (chatBackend === "servers" && state.hasConnections) {
      startNewTask();
      return;
    }
    setChatBackend("agent-native");
    startNewAgentNativeChat();
    selectTab("threads");
  };
}
