import { Platform, ScrollView, View } from "react-native";

import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useWorkspaceState } from "../../state/workspace";
import {
  setChatBackend,
  startNewAgentNativeChat,
  useChatBackend,
} from "../agent-native-chat/chatBackend";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { AppTile } from "./AppsHomeSection";
import { setPendingApp } from "./companionStore";
import { beginLaunch } from "./launchTimings";
import { allApps, type CatalogApp } from "./mobileApps";
import { pinnedAppsStore, usePinnedAppIds } from "./pinnedAppsStore";
import { appViewPool } from "./warmRuntime";

/**
 * The Apps tab: every workspace app as a grid. Like the desktop, launching one opens a new chat of
 * its own with the app window on top, which can be toggled open or closed over the conversation.
 */
export function AppsTabScreen() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const chatBackend = useChatBackend();
  const { state } = useWorkspaceState();
  const pinnedIds = usePinnedAppIds();

  const open = (app: CatalogApp) => {
    beginLaunch(app.baseUrl);
    // The page starts loading now, while the chat that will show it is still being made.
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

  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <ScrollView
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : undefined}
        contentContainerClassName="px-5 pb-32 pt-4"
      >
        <View className="flex-row flex-wrap justify-between gap-y-6">
          {allApps.map((app) => (
            <AppTile
              key={app.app}
              app={app}
              pinned={pinnedIds.includes(app.app)}
              onTogglePin={(target) => pinnedAppsStore.togglePin(target.app)}
              onOpen={open}
            />
          ))}
        </View>
      </ScrollView>
    </>
  );
}
