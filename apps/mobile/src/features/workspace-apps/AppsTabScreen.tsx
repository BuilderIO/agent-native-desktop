import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { deriveFullWidthBottomBarInsets } from "../../lib/reserved-regions";
import { useBottomRowHeight } from "../bottom-row/bottomRow";
import { usePairedMacs } from "../mac-handoff/macHandoffState";
import { requestMacApps } from "./MacAppsSync";
import { useLibrary } from "./useLibrary";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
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
import { Menu } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { LauncherCatalog, type LauncherTab, type StoreRow } from "./LauncherCatalog";
import { AppArtwork } from "./AppArtwork";
import { launcherEnabled } from "./launcherEnabled";
import { SearchField } from "../../components/ui/SearchField";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppTile } from "./AppsHomeSection";
import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { splitPinnedWorkspaceApps, useWorkspaceAppGroups, visibleLauncherApps } from "./mobileApps";
import { pinnedAppsStore, usePinnedAppIds } from "./pinnedAppsStore";
import { useOpenWorkspaceApp } from "./useOpenWorkspaceApp";

export function AppsTabScreen({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const navigation = useNavigation();
  const gt = useGT();
  const { apps } = useLibrary();
  const paired = usePairedMacs().destinations.length > 0;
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
  const [tab, setTab] = useState<LauncherTab>("library");
  const selectTab = (next: LauncherTab) => {
    requestMacApps();
    setTab(next);
    setQuery("");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home and Add show a Mac's list, so ask it again as they come on screen.
  useEffect(() => requestMacApps(), []);
  const trimmed = query.trim().toLowerCase();
  // Keep the disconnect menu reachable when all compatible apps are pinned or filtered out.
  const keepConnectedWorkspaces = launcherEnabled && tab === "store" && !trimmed;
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
  const home = launcherEnabled && tab === "library";
  const hasMultipleWorkspaces = groups.length > 1;
  const gridApps = home
    ? [...pinnedApps, ...unpinnedGroups.flatMap((group) => group.apps)]
    : pinnedApps;
  const hasWorkspaceResults =
    gridApps.length > 0 || unpinnedGroups.some((group) => group.apps.length > 0);
  const count =
    apps.filter((app) => app.onHome).length +
    groups.reduce(
      (total, group) => total + visibleLauncherApps(group.apps, { browserEnabled }).length,
      0,
    );
  const compact = home && count <= (wideGrid ? 20 : 16);
  const showSearch = !compact || query.length > 0;
  const metrics = useNativeLayoutMetrics();
  const bottomRowHeight = useBottomRowHeight();
  const aboveChat = embedded && !home;
  const compactHome = embedded && compact && !showSearch;
  // The column reserves the vertical status bar, but a short grid fits below it.
  const rail =
    compactHome &&
    metrics &&
    metrics.verticalBarEdge !== "none" &&
    count < 12 &&
    metrics.height >= 660
      ? metrics
      : null;
  const controls = deriveFullWidthBottomBarInsets(rail);
  const addTile = (
    <View style={{ width: tileWidth }} className="items-center py-2.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Add`}
        accessibilityHint={gt`Apps & Mods`}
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
  // First in Add until a Mac is connected, then after the apps, for another one.
  const connectRow =
    tab === "store" && !trimmed && Platform.OS === "ios" ? (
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
    ) : null;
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
  const gridStyle = wideGrid
    ? ({ width: "100%", maxWidth: 560, alignSelf: "center" } as const)
    : undefined;
  const tabs =
    launcherEnabled && tab !== "library" ? (
      <View className="flex-row items-center gap-3" style={gridStyle}>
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
              { value: "store", label: gt`Apps & Mods` },
              { value: "mods", label: gt`Mods` },
            ]}
            selected={tab}
            onSelect={selectTab}
          />
        </View>
      </View>
    ) : null;
  const workspaceHeader = (group: (typeof unpinnedGroups)[number]) => (
    <View className="flex-row items-center justify-between">
      <Text
        className="min-w-0 flex-1 text-xs font-t3-bold uppercase text-foreground-muted"
        numberOfLines={1}
      >
        {group.isLabs && !hasMultipleWorkspaces ? <T>Workspace apps</T> : group.workspaceName}
      </Text>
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
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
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
  );
  const workspaceRows: ReadonlyArray<StoreRow> =
    tab === "store"
      ? unpinnedGroups.flatMap((group) =>
          group.apps.map((app) => ({
            key: app.app,
            name: app.name,
            detail: group.workspaceName,
            icon: <AppArtwork id={app.app} icon={app.icon} size={46} />,
            owned: true,
            onPress: () => open(app),
          })),
        )
      : [];
  // A connected workspace keeps its way out, even with no app of its own to list.
  const workspaceMenus = unpinnedGroups
    .filter((group) => !group.isLabs && group.origin)
    .map((group) => <View key={group.workspaceId}>{workspaceHeader(group)}</View>);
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
            : aboveChat
              ? { marginBottom: bottomRowHeight + 8 }
              : undefined
        }
        contentInsetAdjustmentBehavior={
          embedded ? "never" : Platform.OS === "ios" ? "automatic" : undefined
        }
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps={launcherEnabled ? "handled" : undefined}
        contentContainerClassName={
          compactHome
            ? "grow justify-center px-5 pb-32 pt-5"
            : aboveChat
              ? "px-5 py-4"
              : "px-5 pb-32 pt-4"
        }
      >
        <View className="gap-5" style={gridStyle}>
          {!embedded ? tabs : null}
          {showSearch && tab !== "mods" ? (
            <View className="flex-row items-center">{searchField}</View>
          ) : null}
          {paired ? null : connectRow}
          {launcherEnabled ? (
            <LauncherCatalog
              tab={tab}
              query={trimmed}
              tileWidth={tileWidth}
              workspaceRows={workspaceRows}
            >
              {tab === "mods" ? (
                searchField
              ) : home && (!trimmed || workspaceTiles.length) ? (
                <>
                  {workspaceTiles}
                  {!trimmed ? addTile : null}
                </>
              ) : null}
            </LauncherCatalog>
          ) : null}
          {tab === "mods" || home ? null : !hasWorkspaceResults && !keepConnectedWorkspaces ? (
            !launcherEnabled && (
              <Text className="py-8 text-center text-sm text-foreground-muted">
                <T>No matching apps</T>
              </Text>
            )
          ) : launcherEnabled ? (
            workspaceMenus
          ) : (
            <>
              {gridApps.length > 0 ? (
                <View className="-mx-1.5 flex-row flex-wrap">{workspaceTiles}</View>
              ) : null}
              {unpinnedGroups.map((group) => (
                <View key={group.workspaceId} className="gap-3">
                  {workspaceHeader(group)}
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
          {paired ? connectRow : null}
        </View>
      </ScrollView>
    </>
  );
}
