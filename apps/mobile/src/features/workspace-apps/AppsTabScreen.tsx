import { useOpenEditor } from "./useOpenEditor";
import { MacLibrary, useMacLibrary } from "./MacApps";
import { openSettings } from "../settings/settings-navigation";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useNavigation } from "@react-navigation/native";
import { useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { saveMobilePreferences, mobilePreferencesAtom } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import {
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type TextInputInstance,
} from "react-native";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { t3Web } from "./launcherEditors";
import { LauncherCatalog, matchesT3, type LauncherTab } from "./LauncherCatalog";
import { launcherEnabled } from "./launcherEnabled";
import { SearchField } from "../../components/ui/SearchField";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppArtwork } from "./AppArtwork";
import { useAppSnapshot } from "./AppPoster";
import { AppTile } from "./AppsHomeSection";
import { ConnectWorkspaceSheet } from "./ConnectWorkspaceSheet";
import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import {
  getReadyApps,
  splitPinnedWorkspaceApps,
  useReadyApps,
  useWorkspaceAppGroups,
  visibleLauncherApps,
  type CatalogApp,
} from "./mobileApps";
import { openAppsStore, pinnedAppsStore, useOpenAppIds, usePinnedAppIds } from "./pinnedAppsStore";
import { useOpenWorkspaceApp } from "./useOpenWorkspaceApp";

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
      accessibilityLabel={gt`Switch to ${{ name: props.app.name }}`}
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
          <AppArtwork id={props.app.editor?.id ?? props.app.app} icon={props.app.icon} size={42} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close ${{ name: props.app.name }}`}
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
        <AppArtwork id={props.app.editor?.id ?? props.app.app} icon={props.app.icon} size={22} />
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
  const navigation = useNavigation();
  const openEditor = useOpenEditor();
  const gt = useGT();
  const library = useMacLibrary();
  const open = useOpenWorkspaceApp();
  const pinnedIds = usePinnedAppIds();
  const openIds = useOpenAppIds();
  const readyApps = useReadyApps();
  const groups = useWorkspaceAppGroups();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const visibleReadyApps = visibleLauncherApps(readyApps, { browserEnabled });
  const { width: windowWidth } = useWindowDimensions();
  const wideGrid = windowWidth >= 600;
  const tileWidth = wideGrid ? "20%" : "25%";
  const searchRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");
  const [connectOpen, setConnectOpen] = useState(false);
  const [tab, setTab] = useState<LauncherTab>("library");
  const [showRecipes, setShowRecipes] = useState(false);

  if (showRecipes) {
    return <MobileRecipesScreen onBack={() => setShowRecipes(false)} />;
  }

  const recipeCard = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open Recipes`}
      onPress={() => setShowRecipes(true)}
      className="flex-row items-center justify-between rounded-2xl border border-border bg-card px-4 py-3 active:opacity-80"
    >
      <View className="gap-0.5">
        <Text className="text-sm font-t3-bold text-foreground">
          <T>Recipes</T>
        </Text>
        <Text className="text-xs text-foreground-muted">
          <T>Ready-to-customize workflows</T>
        </Text>
      </View>
      <SymbolView
        name="chevron.right"
        size={13}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
    </Pressable>
  );

  const runningApps = openIds.flatMap((id) => {
    const match = openAppsStore.getEditor(id) ?? visibleReadyApps.find((app) => app.app === id);
    return match ? [match] : [];
  });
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
  const showT3 =
    launcherEnabled &&
    tab === "library" &&
    matchesT3(trimmed) &&
    !library.items.some((app) => app.id === "t3");
  const hasWorkspaceResults =
    (tab === "library" && library.items.some((app) => app.name.toLowerCase().includes(trimmed))) ||
    showT3 ||
    pinnedApps.length > 0 ||
    unpinnedGroups.length > 0;
  const hasMultipleWorkspaces = groups.length > 1;
  const singleGrid =
    launcherEnabled && tab === "library" && !hasMultipleWorkspaces && groups[0]?.isLabs;
  const gridApps = singleGrid
    ? [...pinnedApps, ...unpinnedGroups.flatMap((group) => group.apps)]
    : pinnedApps;

  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <ScrollView
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : undefined}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps={launcherEnabled ? "handled" : undefined}
        contentContainerClassName="px-5 pb-32 pt-4"
      >
        <View
          className="gap-5"
          style={wideGrid ? { width: "100%", maxWidth: 560, alignSelf: "center" } : undefined}
        >
          {launcherEnabled ? (
            <SegmentedControl<LauncherTab>
              role="tab"
              options={[
                { value: "library", label: gt`My Apps` },
                { value: "store", label: gt`App Store` },
                { value: "mods", label: gt`Mods` },
              ]}
              selected={tab}
              onSelect={(next) => {
                setTab(next);
                setQuery("");
              }}
            />
          ) : null}
          {!launcherEnabled ? recipeCard : null}
          <View className="flex-row items-center gap-2">
            <SearchField
              autoFocus={false}
              inputRef={searchRef}
              accessibilityLabel={tab === "mods" ? gt`Search mods` : gt`Search apps`}
              clearAccessibilityLabel={gt`Clear search`}
              placeholder={tab === "mods" ? gt`Search mods` : gt`Search apps`}
              value={query}
              onChangeText={setQuery}
            />
          </View>
          {launcherEnabled && tab === "library" ? (
            <MacLibrary library={library} query={trimmed} tileWidth={tileWidth} />
          ) : null}
          {launcherEnabled ? (
            <LauncherCatalog
              macApps={library.items}
              macId={library.mac?.environmentId}
              tab={tab}
              query={trimmed}
              tileWidth={tileWidth}
              hasWorkspaceResults={hasWorkspaceResults}
            />
          ) : null}

          {tab === "library" && runningApps.length > 0 && trimmed.length === 0 ? (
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

          {tab === "mods" ? null : !hasWorkspaceResults ? (
            !launcherEnabled && (
              <View className="items-center py-8">
                <Text className="text-sm text-foreground-muted">
                  <T>No matching apps</T>
                </Text>
              </View>
            )
          ) : (
            <>
              {gridApps.length > 0 || showT3 ? (
                <View className="gap-3">
                  {!singleGrid && gridApps.length > 0 ? (
                    <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                      <T>Pinned</T>
                    </Text>
                  ) : null}
                  <View className="-mx-1.5 flex-row flex-wrap">
                    {showT3 ? (
                      <View style={{ width: tileWidth }} className="items-center py-2.5">
                        <AppTile
                          app={{
                            app: "t3",
                            name: "T3 Code",
                            baseUrl: t3Web.url,
                            icon: "code",
                            ready: true,
                          }}
                          onOpen={() => openEditor({ id: "t3" })}
                        />
                      </View>
                    ) : null}
                    {gridApps.map((app) => (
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
          {tab === "library" ? (
            <View className="flex-row flex-wrap items-center justify-center gap-2 pt-4">
              <Button
                label={gt`Connect workspace`}
                icon="plus"
                size="compact"
                tone="text"
                accessibilityLabel={gt`Connect workspace`}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setConnectOpen(true);
                }}
              />
              {launcherEnabled && Platform.OS === "ios" && !trimmed && !library.mac ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Connect Mac`}
                  onPress={() => openSettings(navigation, "SettingsEnvironmentNew")}
                />
              ) : null}
              {launcherEnabled && !trimmed ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Recipes`}
                  accessibilityLabel={gt`Open Recipes`}
                  onPress={() => setShowRecipes(true)}
                />
              ) : null}
            </View>
          ) : null}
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

const MOBILE_RECIPES = [
  {
    id: "recipe-meeting-notes-to-todos",
    title: msg("Meeting notes to To-Dos"),
    apps: msg("Granola or Meeting Notes · Tasks"),
    description: msg(
      "After a meeting, suggest prioritized To-Dos from your notes. Review the suggestions before adding them to Tasks.",
    ),
    prompt: msg(
      "Help me customize the Meeting notes to To-Dos recipe. After a meeting in Granola or the built-in meeting recorder, suggest prioritized To-Dos in Advisor. Only add them to Tasks after I click Yes.",
    ),
  },
  {
    id: "recipe-slack-requests-to-todos",
    title: msg("Slack requests to To-Dos"),
    apps: msg("Slack · Tasks"),
    description: msg(
      "Collect requests directed to you in a Slack follow-ups list, with links back to each message.",
    ),
    prompt: msg(
      "Help me customize the Slack requests to To-Dos recipe. Add requests directed to me to a Slack follow-ups list in Tasks, include a deep link to each Slack message, and complete an item when I reply that it is done or mark it off.",
    ),
  },
  {
    id: "recipe-vip-mail-slack-alerts",
    title: msg("VIP Mail & Slack Alerts"),
    apps: msg("Mail · Slack · Advisor"),
    description: msg(
      "Surface urgent messages from important people and direct mentions in Advisor.",
    ),
    prompt: msg(
      "Help me customize the VIP Mail & Slack Alerts recipe. Monitor incoming Mail and Slack for urgent human messages and direct mentions, and surface high-priority items in Advisor.",
    ),
  },
  {
    id: "recipe-morning-rollup",
    title: msg("Morning Rollup"),
    apps: msg("Slack · Mail · Tasks · Calendar"),
    description: msg(
      "Start the day with high-priority Slack messages, prioritized emails, and today’s key tasks and meetings.",
    ),
    prompt: msg(
      "Help me customize the Morning Rollup recipe. Each morning, summarize my high-priority Slack messages, prioritized emails, and today's key tasks and meetings in one concise rollup.",
    ),
  },
] as const;

function MobileRecipesScreen(props: { readonly onBack: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const enabled = AsyncResult.isSuccess(preferences)
    ? (preferences.value.enabledRecipes ?? [])
    : [];
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-5 pb-32 pt-4"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Back to Apps`}
        onPress={props.onBack}
        className="self-start rounded-full bg-subtle px-3 py-2"
      >
        <Text className="text-sm font-t3-medium text-foreground">
          <T>Back to Apps</T>
        </Text>
      </Pressable>
      <View className="gap-1">
        <Text className="text-2xl font-t3-bold text-foreground">
          <T>Recipes</T>
        </Text>
        <Text className="text-sm leading-normal text-foreground-muted">
          <T>Connect your apps with ready-to-customize workflows.</T>
        </Text>
      </View>
      <SettingsSection title={gt`Built-in recipes`}>
        {MOBILE_RECIPES.map((recipe) => (
          <View
            key={recipe.id}
            className="gap-2 border-b border-border-subtle px-1 py-3 last:border-b-0"
          >
            <ListToggleRow
              label={m(recipe.title)}
              description={m(recipe.description)}
              icon="point.3.connected.trianglepath.dotted"
              value={enabled.includes(recipe.id)}
              disabled={!AsyncResult.isSuccess(preferences) || preferences.waiting}
              onValueChange={(value) => {
                const next = value
                  ? [...enabled, recipe.id]
                  : enabled.filter((id) => id !== recipe.id);
                void savePreferences({ enabledRecipes: next });
              }}
            />
            <Text className="px-3 text-xs text-foreground-muted">{m(recipe.apps)}</Text>
            <Button
              label={gt`Ask Advisor`}
              icon="robot"
              size="compact"
              tone="secondary"
              onPress={() => navigation.navigate("NewTaskProject", { prompt: m(recipe.prompt) })}
            />
          </View>
        ))}
      </SettingsSection>
      <Text className="text-xs leading-normal text-foreground-muted">
        <T>
          Enabling saves your recipe selection on this device. Automated actions will be available
          when recipe support ships.
        </T>
      </Text>
    </ScreenScrollView>
  );
}
