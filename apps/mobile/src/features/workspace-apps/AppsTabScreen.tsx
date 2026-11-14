import { HeaderHeightContext } from "@react-navigation/elements";
import { use, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useWorkspaceState } from "../../state/workspace";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useWorkspaceTabs } from "../workspace/WorkspaceTabsContext";
import { AppGlyph } from "./AppGlyph";
import { AppTile } from "./AppsHomeSection";
import { HostedAppView } from "./HostedAppView";
import { setPendingApp } from "./companionStore";
import { allApps, type CatalogApp } from "./mobileApps";

/**
 * The Apps tab: every workspace app as a grid. With a server connected, an app opens in a new chat
 * with the app docked; without one it opens full screen on its own, so there is nothing to set up.
 */
export function AppsTabScreen() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const { state } = useWorkspaceState();
  const [standalone, setStandalone] = useState<CatalogApp | null>(null);
  const insets = useSafeAreaInsets();
  const headerHeight = use(HeaderHeightContext) ?? insets.top + 44;
  const bottomClearance = useWorkspaceTabs()?.bottomClearance ?? 0;

  const open = (app: CatalogApp) => {
    if (state.hasConnections) {
      setPendingApp(app);
      startNewTask();
    } else {
      setStandalone(app);
    }
  };

  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {standalone ? (
        <View
          className="flex-1"
          style={{ paddingTop: headerHeight, paddingBottom: bottomClearance }}
        >
          <View className="h-11 flex-row items-center gap-2 border-b border-border px-3">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to apps"
              hitSlop={8}
              onPress={() => setStandalone(null)}
            >
              <Text className="text-sm font-t3-bold text-foreground-muted">‹ Apps</Text>
            </Pressable>
            <AppGlyph icon={standalone.icon} size={18} />
            <Text className="flex-1 text-sm font-t3-bold text-foreground" numberOfLines={1}>
              {standalone.name}
            </Text>
          </View>
          <HostedAppView key={standalone.app} baseUrl={standalone.baseUrl} name={standalone.name} />
        </View>
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : undefined}
          contentContainerClassName="px-5 pb-32 pt-4"
        >
          <View className="flex-row flex-wrap justify-between gap-y-6">
            {allApps.map((app) => (
              <AppTile key={app.app} app={app} onOpen={open} />
            ))}
          </View>
        </ScrollView>
      )}
    </>
  );
}
