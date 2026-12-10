import { useWorkspaceState } from "../../state/workspace";
import {
  setChatBackend,
  startNewAgentNativeChat,
  useChatBackend,
} from "../agent-native-chat/chatBackend";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { setPendingApp } from "./companionStore";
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
