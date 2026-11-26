import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type TextInputInstance,
} from "react-native";
import { T, useGT, Var } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SearchField } from "../../components/ui/SearchField";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useWorkspaceState } from "../../state/workspace";
import {
  setChatBackend,
  startNewAgentNativeChat,
  useChatBackend,
} from "../agent-native-chat/chatBackend";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { AppGlyph } from "./AppGlyph";
import { useAppSnapshot } from "./AppPoster";
import { AppTile } from "./AppsHomeSection";
import { setPendingApp } from "./companionStore";
import { beginLaunch } from "./launchTimings";
import { allApps, type CatalogApp } from "./mobileApps";
import { openAppsStore, pinnedAppsStore, useOpenAppIds, usePinnedAppIds } from "./pinnedAppsStore";
import { appViewPool } from "./warmRuntime";

function RunningAppCard(props: {
  readonly app: CatalogApp;
  readonly onOpen: (app: CatalogApp) => void;
  readonly onClose: (app: CatalogApp) => void;
}) {
  const gt = useGT();
  const poster = useAppSnapshot(props.app.baseUrl);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Switch to {name}", { name: props.app.name })}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onOpen(props.app);
      }}
      className="w-36 overflow-hidden rounded-2xl border border-border bg-card active:opacity-80"
    >
      <View className="h-24 items-center justify-center border-b border-border-subtle bg-screen">
        {poster?.uri ? (
          <Image
            source={{ uri: poster.uri }}
            contentFit="cover"
            contentPosition="top"
            style={{ position: "absolute", inset: 0 }}
          />
        ) : (
          <AppGlyph icon={props.app.icon} size={24} variant="badge" badgeSize={42} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Close {name}", { name: props.app.name })}
          hitSlop={6}
          onPress={(event) => {
            event.stopPropagation();
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            props.onClose(props.app);
          }}
          className="absolute right-2 top-2 size-6 items-center justify-center rounded-full bg-sheet/90 active:opacity-70"
        >
          <SymbolView name="xmark" size={11} tintColorClassName="accent-icon" type="monochrome" />
        </Pressable>
      </View>
      <View className="flex-row items-center gap-2 px-2.5 py-2">
        <AppGlyph icon={props.app.icon} size={13} variant="badge" badgeSize={22} />
        <Text className="min-w-0 flex-1 text-xs font-t3-medium text-foreground" numberOfLines={1}>
          {props.app.name}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * Spatial Apps Launcher: live Running Now snapshot deck on top, search bar, and clean semantic
 * app grid containing only launchable workspace apps.
 */
export function AppsTabScreen() {
  const gt = useGT();
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const chatBackend = useChatBackend();
  const { state } = useWorkspaceState();
  const pinnedIds = usePinnedAppIds();
  const openIds = useOpenAppIds();
  const { width: windowWidth } = useWindowDimensions();
  const wideGrid = windowWidth >= 600;
  const tileWidth = wideGrid ? "20%" : "25%";
  const searchRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");

  const open = (app: CatalogApp) => {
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

  const readyApps = allApps.filter((app) => app.ready);
  const runningApps = openIds.flatMap((id) => {
    const match = readyApps.find((app) => app.app === id);
    return match ? [match] : [];
  });
  const trimmed = query.trim().toLowerCase();
  const visibleApps =
    trimmed.length === 0
      ? readyApps
      : readyApps.filter((app) => app.name.toLowerCase().includes(trimmed));

  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <ScrollView
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : undefined}
        keyboardDismissMode="on-drag"
        contentContainerClassName="px-5 pb-32 pt-4"
      >
        <View
          className="gap-5"
          style={wideGrid ? { width: "100%", maxWidth: 560, alignSelf: "center" } : undefined}
        >
          <SearchField
            autoFocus={false}
            inputRef={searchRef}
            accessibilityLabel={gt("Search apps")}
            clearAccessibilityLabel={gt("Clear search")}
            placeholder={gt("Search apps")}
            value={query}
            onChangeText={setQuery}
          />

          {runningApps.length > 0 && trimmed.length === 0 ? (
            <View className="gap-2.5">
              <View className="flex-row items-center justify-between">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  <T>Running now</T>
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>
                    <Var>{runningApps.length}</Var> warm
                  </T>
                </Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10 }}
              >
                {runningApps.map((app) => (
                  <RunningAppCard
                    key={app.app}
                    app={app}
                    onOpen={open}
                    onClose={(target) => openAppsStore.closeOpen(target.app)}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}

          <View className="gap-3">
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                <T>Workspace apps</T>
              </Text>
              <Text className="text-2xs text-foreground-muted">
                <T>Hold for options</T>
              </Text>
            </View>
            {visibleApps.length === 0 ? (
              <View className="items-center py-8">
                <Text className="text-sm text-foreground-muted">
                  <T>No matching apps</T>
                </Text>
              </View>
            ) : (
              <View className="-mx-1.5 flex-row flex-wrap">
                {visibleApps.map((app) => (
                  <View key={app.app} style={{ width: tileWidth }} className="items-center py-2.5">
                    <AppTile
                      app={app}
                      pinned={pinnedIds.includes(app.app)}
                      onTogglePin={(target) => pinnedAppsStore.togglePin(target.app)}
                      onOpen={open}
                    />
                  </View>
                ))}
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    </>
  );
}
