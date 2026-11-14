import { useState } from "react";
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
import { useAppsTabTaps } from "./appsTabSignal";
import { setPendingApp } from "./companionStore";
import { allApps, type CatalogApp } from "./mobileApps";

/**
 * The Apps tab: every workspace app as a grid. With a server connected, an app opens in a new chat
 * with the app docked; without one it opens full screen on its own, so there is nothing to set up.
 * Opened apps stay loaded behind the list, so coming back finds each exactly where it was.
 */
export function AppsTabScreen() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const { state } = useWorkspaceState();
  const [opened, setOpened] = useState<ReadonlyArray<CatalogApp>>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const bottomClearance = useWorkspaceTabs()?.bottomClearance ?? 0;
  // Tapping the Apps tab again goes back to the list.
  const taps = useAppsTabTaps();
  const [handledTaps, setHandledTaps] = useState(taps);
  if (taps !== handledTaps) {
    setHandledTaps(taps);
    setActiveId(null);
  }

  const open = (app: CatalogApp) => {
    if (state.hasConnections) {
      setPendingApp(app);
      startNewTask();
      return;
    }
    setOpened((current) =>
      current.some((entry) => entry.app === app.app) ? current : [...current, app],
    );
    setActiveId(app.app);
  };
  const active = opened.find((entry) => entry.app === activeId) ?? null;

  return (
    <>
      <NativeStackScreenOptions
        options={{ headerShown: active === null, headerSearchBarOptions: undefined }}
      />
      {opened.map((app) => (
        <View
          key={app.app}
          className="flex-1"
          style={{
            display: app.app === activeId ? "flex" : "none",
            paddingTop: insets.top,
            paddingBottom: bottomClearance,
          }}
        >
          <View className="h-10 flex-row items-center gap-2 border-b border-border px-3">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to apps"
              hitSlop={8}
              onPress={() => setActiveId(null)}
            >
              <Text className="text-sm font-t3-bold text-foreground-muted">‹ Apps</Text>
            </Pressable>
            <AppGlyph icon={app.icon} size={18} />
            <Text className="flex-1 text-sm font-t3-bold text-foreground" numberOfLines={1}>
              {app.name}
            </Text>
          </View>
          <HostedAppView baseUrl={app.baseUrl} name={app.name} />
        </View>
      ))}
      {active === null ? (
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
      ) : null}
    </>
  );
}
