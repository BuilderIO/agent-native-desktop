import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { deriveFullWidthBottomBarInsets } from "../../lib/reserved-regions";
import { Sheet } from "../../components/ui/Sheet";
import { MacPicker, useMacLibrary } from "./MacApps";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type TextInputInstance,
} from "react-native";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { LauncherCatalog, libraryEditors, type LauncherTab } from "./LauncherCatalog";
import { launcherEnabled } from "./launcherEnabled";
import { SearchField } from "../../components/ui/SearchField";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppArtwork } from "./AppArtwork";
import { AppTile } from "./AppsHomeSection";
import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { splitPinnedWorkspaceApps, useWorkspaceAppGroups, visibleLauncherApps } from "./mobileApps";
import { pinnedAppsStore, usePinnedAppIds } from "./pinnedAppsStore";
import { useOpenWorkspaceApp } from "./useOpenWorkspaceApp";

export function AppsTabScreen({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const navigation = useNavigation();
  const gt = useGT();
  const library = useMacLibrary();
  const open = useOpenWorkspaceApp();
  const connectMac = () => navigation.navigate("SettingsEnvironmentNew", { fromApps: true });
  const pinnedIds = usePinnedAppIds();
  const groups = useWorkspaceAppGroups();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const { width: windowWidth } = useWindowDimensions();
  const wideGrid = windowWidth >= 600;
  const tileWidth = wideGrid ? "20%" : "25%";
  const searchRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");
  const [showPosthog, setShowPosthog] = useState(false);
  const [tab, setTab] = useState<LauncherTab>("library");
  const selectTab = (next: LauncherTab) => {
    setTab(next);
    setQuery("");
  };
  const trimmed = query.trim().toLowerCase();
  // Keep the disconnect menu reachable when all compatible apps are pinned or filtered out.
  const keepConnectedWorkspaces = launcherEnabled && tab === "library" && !trimmed;
  const visibleGroups = groups.map((group) => {
    const enabledApps = visibleLauncherApps(group.apps, { browserEnabled });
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
  });
  const { pinnedApps, groups: unpinnedGroups } = splitPinnedWorkspaceApps(
    visibleGroups,
    tab === "store" ? [] : pinnedIds,
    keepConnectedWorkspaces,
  );
  const hasWorkspaceResults =
    (tab === "library" && library.items.some((app) => app.name.toLowerCase().includes(trimmed))) ||
    pinnedApps.length > 0 ||
    unpinnedGroups.length > 0;
  const hasMultipleWorkspaces = groups.length > 1;
  const singleGrid =
    launcherEnabled && tab === "library" && !hasMultipleWorkspaces && groups[0]?.isLabs;
  const gridApps = singleGrid
    ? [...pinnedApps, ...unpinnedGroups.flatMap((group) => group.apps)]
    : pinnedApps;

  const home = launcherEnabled && tab === "library";
  const count =
    libraryEditors(library.items, library.apps, true).length +
    groups.reduce(
      (total, group) => total + visibleLauncherApps(group.apps, { browserEnabled }).length,
      0,
    );
  const compact = home && !hasMultipleWorkspaces && count < (wideGrid ? 20 : 12);
  const showSearch = !compact || query.length > 0;
  const metrics = useNativeLayoutMetrics();
  const compactHome = embedded && compact && !showSearch;
  // The column reserves the vertical status bar, but a short grid fits below it.
  const rail =
    compactHome &&
    metrics &&
    metrics.verticalBarEdge !== "none" &&
    metrics.height >= 660 &&
    library.destinations.length < 2
      ? metrics
      : null;
  const controls = deriveFullWidthBottomBarInsets(rail);
  const addTile = (
    <View style={{ width: tileWidth }} className="items-center py-2.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Add`}
        accessibilityHint={gt`App Store`}
        className="w-[72px] items-center gap-1.5 active:opacity-75"
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          selectTab("store");
        }}
      >
        <View className="size-14 items-center justify-center rounded-2xl bg-subtle">
          <SymbolView
            name="plus"
            size={24}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Text className="text-xs font-t3-medium text-foreground-muted">
          <T>Add</T>
        </Text>
      </Pressable>
    </View>
  );
  const workspaceTiles = gridApps.map((app) => (
    <View key={app.app} style={{ width: tileWidth }} className="items-center py-2.5">
      <AppTile
        app={app}
        pinned={pinnedIds.includes(app.app)}
        onTogglePin={(target) => pinnedAppsStore.togglePin(target.app)}
        onOpen={open}
      />
    </View>
  ));
  const searchField = (
    <SearchField
      autoFocus={false}
      inputRef={searchRef}
      accessibilityLabel={tab === "mods" ? gt`Search mods` : gt`Search apps`}
      clearAccessibilityLabel={gt`Clear search`}
      placeholder={tab === "mods" ? gt`Search mods` : gt`Search apps`}
      value={query}
      onChangeText={setQuery}
    />
  );
  const tabs =
    launcherEnabled && tab !== "library" ? (
      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back to Apps`}
          className="size-10 items-center justify-center rounded-full bg-subtle active:opacity-70"
          onPress={() => selectTab("library")}
        >
          <SymbolView
            name="chevron.left"
            size={16}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
        <View className="flex-1">
          <SegmentedControl<"store" | "mods">
            role="tab"
            options={[
              { value: "store", label: gt`App Store` },
              { value: "mods", label: gt`Mods` },
            ]}
            selected={tab}
            onSelect={selectTab}
          />
        </View>
      </View>
    ) : null;
  return (
    <>
      {!embedded ? (
        <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      ) : null}
      {embedded && tabs ? <View className="px-5 pb-1 pt-4">{tabs}</View> : null}
      <ScrollView
        key={tab}
        style={
          rail
            ? {
                marginLeft: controls.left - rail.safeArea.left,
                marginRight: controls.right - rail.safeArea.right,
              }
            : undefined
        }
        contentInsetAdjustmentBehavior={
          embedded ? "never" : Platform.OS === "ios" ? "automatic" : undefined
        }
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps={launcherEnabled ? "handled" : undefined}
        contentContainerClassName={
          compactHome ? "grow justify-center px-5 pb-32 pt-5" : "px-5 pb-32 pt-4"
        }
      >
        <View
          className="gap-5"
          style={wideGrid ? { width: "100%", maxWidth: 560, alignSelf: "center" } : undefined}
        >
          {!embedded ? tabs : null}
          {showSearch && tab !== "mods" ? (
            <View className="flex-row items-center">{searchField}</View>
          ) : null}
          {tab === "store" && !trimmed && !library.mac && Platform.OS === "ios" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Connect Mac`}
              onPress={connectMac}
              className="flex-row items-center gap-3 rounded-2xl bg-subtle px-4 py-3 active:opacity-70"
            >
              <SymbolView
                name="desktopcomputer"
                size={19}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <Text className="flex-1 text-sm font-t3-medium text-foreground">
                <T>Connect Mac</T>
              </Text>
              <SymbolView
                name="chevron.right"
                size={12}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          ) : null}
          {home ? <MacPicker library={library} /> : null}
          {launcherEnabled ? (
            <LauncherCatalog
              macApps={library.items}
              macId={library.mac?.environmentId}
              tab={tab}
              query={trimmed}
              tileWidth={tileWidth}
              hasWorkspaceResults={hasWorkspaceResults}
              onPosthogSetup={() => setShowPosthog(true)}
            >
              {tab === "mods" ? (
                searchField
              ) : home && (!trimmed || (singleGrid && workspaceTiles.length)) ? (
                <>
                  {singleGrid ? workspaceTiles : null}
                  {!trimmed ? addTile : null}
                </>
              ) : null}
            </LauncherCatalog>
          ) : null}
          {tab === "mods" ? null : !hasWorkspaceResults ? (
            !launcherEnabled && (
              <Text className="py-8 text-center text-sm text-foreground-muted">
                <T>No matching apps</T>
              </Text>
            )
          ) : (
            <>
              {!singleGrid && gridApps.length > 0 ? (
                <View className="gap-3">
                  <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                    <T>Pinned</T>
                  </Text>
                  <View className="-mx-1.5 flex-row flex-wrap">{workspaceTiles}</View>
                </View>
              ) : null}
              {singleGrid
                ? null
                : unpinnedGroups.map((group, groupIndex) => (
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
                          {groupIndex === 0 && group.apps.length > 0 ? (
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
                                  title: gt`Disconnect workspace`,
                                  image: "trash",
                                  attributes: { destructive: true as const },
                                },
                              ]}
                              onPressAction={({ nativeEvent }) => {
                                if (nativeEvent.event === "disconnect" && group.origin) {
                                  void Haptics.impactAsync(
                                    Haptics.ImpactFeedbackStyle.Medium,
                                  ).catch(() => {});
                                  connectedWorkspacesStore.removeWorkspace(group.origin);
                                }
                              }}
                            >
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={gt`Workspace options`}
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
      {showPosthog ? (
        <Sheet title="PostHog" onClose={() => setShowPosthog(false)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="items-center gap-5 px-8 pb-8 pt-4"
          >
            <AppArtwork id="posthog" size={56} />
            <Text className="text-center text-sm text-foreground-muted">
              {library.mac
                ? gt`Open and save PostHog in Agent Native on ${{ mac: library.mac.name }}. Your dashboards will appear here.`
                : gt`Connect your Mac to open your saved PostHog dashboards.`}
            </Text>
            {!library.mac ? (
              <Button
                fullWidth
                tone="primary"
                label={gt`Connect Mac`}
                onPress={() => {
                  setShowPosthog(false);
                  connectMac();
                }}
              />
            ) : null}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
