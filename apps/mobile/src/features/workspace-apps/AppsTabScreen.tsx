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
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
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
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppGlyph } from "./AppGlyph";
import { useAppSnapshot } from "./AppPoster";
import { AppTile } from "./AppsHomeSection";
import { ConnectWorkspaceSheet } from "./ConnectWorkspaceSheet";
import { setPendingApp } from "./companionStore";
import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { beginLaunch } from "./launchTimings";
import {
  getReadyApps,
  LOCAL_BROWSER_APP_ID,
  splitPinnedWorkspaceApps,
  useReadyApps,
  useWorkspaceAppGroups,
  type CatalogApp,
} from "./mobileApps";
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
 * Spatial Apps Launcher: live Running Now snapshot deck on top, search bar + connect workspace
 * control, and clean workspace-grouped semantic app grids across Labs and connected workspaces.
 */
export function AppsTabScreen() {
  const gt = useGT();
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const chatBackend = useChatBackend();
  const { state } = useWorkspaceState();
  const pinnedIds = usePinnedAppIds();
  const openIds = useOpenAppIds();
  const readyApps = useReadyApps();
  const groups = useWorkspaceAppGroups();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const visibleReadyApps = browserEnabled
    ? readyApps
    : readyApps.filter((app) => app.app !== LOCAL_BROWSER_APP_ID);
  const { width: windowWidth } = useWindowDimensions();
  const wideGrid = windowWidth >= 600;
  const tileWidth = wideGrid ? "20%" : "25%";
  const searchRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");
  const [connectOpen, setConnectOpen] = useState(false);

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

  const runningApps = openIds.flatMap((id) => {
    const match = visibleReadyApps.find((app) => app.app === id);
    return match ? [match] : [];
  });
  const trimmed = query.trim().toLowerCase();
  const visibleGroups = groups
    .map((group) => {
      const enabledApps = browserEnabled
        ? group.apps
        : group.apps.filter((app) => app.app !== LOCAL_BROWSER_APP_ID);
      return {
        ...group,
        apps:
          trimmed.length === 0
            ? enabledApps
            : enabledApps.filter(
                (app) =>
                  app.name.toLowerCase().includes(trimmed) ||
                  group.workspaceName.toLowerCase().includes(trimmed),
              ),
      };
    })
    .filter((group) => group.apps.length > 0);
  const { pinnedApps, groups: unpinnedGroups } = splitPinnedWorkspaceApps(visibleGroups, pinnedIds);
  const hasMultipleWorkspaces = groups.length > 1;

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
          <View className="flex-row items-center gap-2">
            <SearchField
              autoFocus={false}
              inputRef={searchRef}
              accessibilityLabel={gt("Search apps")}
              clearAccessibilityLabel={gt("Clear search")}
              placeholder={gt("Search apps")}
              value={query}
              onChangeText={setQuery}
            />
            <Button
              label={gt("Connect")}
              icon="plus"
              size="compact"
              tone="secondary"
              accessibilityLabel={gt("Connect workspace")}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setConnectOpen(true);
              }}
            />
          </View>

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

          {pinnedApps.length === 0 && unpinnedGroups.length === 0 ? (
            <View className="items-center py-8">
              <Text className="text-sm text-foreground-muted">
                <T>No matching apps</T>
              </Text>
            </View>
          ) : (
            <>
              {pinnedApps.length > 0 ? (
                <View className="gap-3">
                  <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                    <T>Pinned</T>
                  </Text>
                  <View className="-mx-1.5 flex-row flex-wrap">
                    {pinnedApps.map((app) => (
                      <View
                        key={app.app}
                        style={{ width: tileWidth }}
                        className="items-center py-2.5"
                      >
                        <AppTile
                          app={app}
                          pinned
                          onTogglePin={(target) => pinnedAppsStore.togglePin(target.app)}
                          onOpen={open}
                        />
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
              {unpinnedGroups.map((group, groupIndex) => (
                <View key={group.workspaceId} className="gap-3">
                  <View className="flex-row items-center justify-between">
                    <Text
                      className="min-w-0 flex-1 text-xs font-t3-bold uppercase text-foreground-muted"
                      numberOfLines={1}
                    >
                      {group.isLabs && !hasMultipleWorkspaces ? (
                        <T>Workspace apps</T>
                      ) : (
                        group.workspaceName
                      )}
                    </Text>
                    <View className="flex-row items-center gap-2">
                      {groupIndex === 0 ? (
                        <Text className="text-2xs text-foreground-muted">
                          <T>Hold for options</T>
                        </Text>
                      ) : null}
                      {!group.isLabs && group.origin ? (
                        <Menu
                          shouldOpenOnLongPress={false}
                          actions={[
                            {
                              id: "disconnect",
                              title: gt("Disconnect workspace"),
                              image: "trash",
                              attributes: { destructive: true as const },
                            },
                          ]}
                          onPressAction={({ nativeEvent }) => {
                            if (nativeEvent.event === "disconnect" && group.origin) {
                              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(
                                () => {},
                              );
                              connectedWorkspacesStore.removeWorkspace(group.origin);
                            }
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt("Workspace options")}
                            hitSlop={8}
                            onPress={() => {}}
                            className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
                          >
                            <SymbolView
                              name="ellipsis"
                              size={13}
                              tintColorClassName="accent-icon"
                              type="monochrome"
                            />
                          </Pressable>
                        </Menu>
                      ) : null}
                    </View>
                  </View>
                  <View className="-mx-1.5 flex-row flex-wrap">
                    {group.apps.map((app) => (
                      <View
                        key={app.app}
                        style={{ width: tileWidth }}
                        className="items-center py-2.5"
                      >
                        <AppTile
                          app={app}
                          pinned={pinnedIds.includes(app.app)}
                          onTogglePin={(target) => pinnedAppsStore.togglePin(target.app)}
                          onOpen={open}
                        />
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </>
          )}
        </View>
      </ScrollView>
      {connectOpen ? (
        <ConnectWorkspaceSheet
          onConnected={(connected) => {
            const target =
              getReadyApps().find(
                (candidate) =>
                  candidate.workspaceId === connected.workspaceId &&
                  candidate.baseUrl.endsWith("/dispatch"),
              ) ??
              getReadyApps().find((candidate) => candidate.workspaceId === connected.workspaceId);
            if (target) open(target);
          }}
          onClose={() => setConnectOpen(false)}
        />
      ) : null}
    </>
  );
}
