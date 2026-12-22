import { useOpenEditor } from "./useOpenEditor";
import { Menu } from "../../components/ui/Menu";
import { SymbolView } from "../../components/ui/AppSymbol";
import { LABS_WORKSPACE_ID } from "@agent-native/shell/appProfile";
import { compactAppName, firstPartyAppName, T3_APP_NAME } from "@agent-native/shell/appNames";
import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Image } from "expo-image";
import { Sheet } from "../../components/ui/Sheet";
import priority from "../../../assets/mods/priority.png";
import split from "../../../assets/mods/split.png";
import dock from "../../../assets/mods/dock.png";
import feed from "../../../assets/mods/feed.png";
import follow from "../../../assets/mods/follow.png";
import photo from "../../../assets/mods/photo.png";
import sidebar from "../../../assets/mods/sidebar.png";
import picker from "../../../assets/mods/picker.png";
import { usePairedMacs, useMacHandoff } from "../mac-handoff/macHandoffState";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { MacHandoffModsSection } from "../mac-handoff";
import { AppArtwork } from "./AppArtwork";
import { editors, type LauncherApps } from "./launcherEditors";

export function ModGallery({
  searchField,
  query,
  apps,
  disabled,
  add,
}: {
  searchField: ReactNode;
  query: string;
  apps: LauncherApps;
  disabled: boolean;
  add: (id: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const openEditor = useOpenEditor();
  const ideas = [
    {
      id: "figcraft",
      app: "FigCraft",
      title: gt`Classic toolbar`,
      description: gt`Move tools to the top and fit more layers in the sidebar.`,
      prompt: gt`In FigCraft, dock the toolbar above the canvas and make layer rows more compact. Keep flyouts, shortcuts and undo working. Show me a preview before keeping the change.`,
    },
    {
      id: "photocraft",
      app: "PhotoCraft",
      title: gt`Before and after`,
      description: gt`Drag a divider to compare your edit with a pinned history state.`,
      prompt: gt`In PhotoCraft, let me pin a history state and drag a divider to compare it with the current image. Keep zoom and pan in sync. Exiting comparison should leave my layers and history untouched.`,
    },
    {
      id: "excalidraw",
      app: "Excalidraw",
      title: gt`Code window`,
      description: gt`Edit syntax-highlighted code directly on the canvas.`,
      prompt: gt`Add a resizable code window to Excalidraw with syntax highlighting and editable file tabs. Preserve my code when saving and reopening. Verify undo and show me the preview.`,
    },
  ];
  const [filter, setFilter] = useState("all");
  const [opened, setOpened] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { selectedDestination } = usePairedMacs();
  const draft = (prompt: string) => {
    setCreating(false);
    navigation.navigate("NewTaskProject", { prompt });
  };
  const mail = firstPartyAppName("mail-2", gt`Mail`);
  const features = [
    {
      key: "priority",
      app: "mail",
      name: mail,
      art: priority,
      title: gt`Priority Inbox`,
      summary: gt`See the conversations that need your attention first.`,
    },
    {
      key: "sidebar",
      app: "t3",
      name: T3_APP_NAME,
      art: sidebar,
      title: gt`Simple Sidebar`,
      summary: gt`Fit more chats and keep approvals in view.`,
    },
    {
      key: "feed",
      app: "team-chat",
      name: firstPartyAppName("slack-2", gt`Team Chat`),
      art: feed,
      title: gt`Priority Feed`,
      summary: gt`Sort unread team activity by importance.`,
    },
    {
      key: "dock",
      app: "mail",
      name: mail,
      art: dock,
      title: gt`Docked Compose`,
      summary: gt`Write an email beside your inbox.`,
    },
    {
      key: "follow",
      app: "tasks",
      name: firstPartyAppName("tasks-2", gt`Tasks`),
      art: follow,
      title: gt`Meeting Follow-ups`,
      summary: gt`Turn meeting notes into tasks.`,
    },
    {
      key: "picker",
      app: "t3",
      name: T3_APP_NAME,
      art: picker,
      title: gt`Browser Element Picker`,
      summary: gt`Point to a page element in chat.`,
    },
    {
      key: "split",
      app: "mail",
      name: mail,
      art: split,
      title: gt`Split Reading Pane`,
      summary: gt`Read a message beside your inbox.`,
    },
    ...editors.map((editor) => ({
      key: editor.id,
      app: editor.id,
      name: editor.name,
      art: photo,
      title: gt`Reference photo`,
      summary: gt`Keep a photo beside your canvas.`,
    })),
  ];
  const appNames = new Map<string, string>([["all", gt`All apps`]]);
  for (const feature of features)
    appNames.set(feature.app, compactAppName(feature.name, LABS_WORKSPACE_ID));
  const { snapshot } = useMacHandoff(selectedDestination);
  for (const mod of snapshot?.reviewedMods ?? []) {
    appNames.set(mod.appId, compactAppName(mod.appName, LABS_WORKSPACE_ID));
  }
  const selectedName = appNames.get(filter) ?? gt`All apps`;
  const reviewedApps = new Set((snapshot?.reviewedMods ?? []).map((mod) => mod.appId));
  const hasMac =
    selectedDestination?.availability === "ready" &&
    ((snapshot?.reviewedMods?.length ?? 0) > 0 ||
      (snapshot?.t3.supported && snapshot.t3.mods.length > 0));
  const visible = features.filter(
    (f) =>
      (filter === "all" || filter === f.app) &&
      !(hasMac && (f.app === "t3" || reviewedApps.has(f.app))) &&
      [f.title, f.name, f.summary].join(" ").toLowerCase().includes(query),
  );
  const detail = features.find((f) => f.key === opened);
  const showMac = filter === "all" || filter === "t3" || reviewedApps.has(filter);
  return (
    <>
      <View className="flex-row items-center gap-2">
        {searchField}
        <View className="max-w-[45%]">
          <Menu
            accessibilityRole="button"
            accessibilityLabel={selectedName}
            shouldOpenOnLongPress={false}
            actions={Array.from(appNames, ([id, title]) => ({
              id,
              title,
              state: id === filter ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => {
              if (appNames.has(nativeEvent.event)) setFilter(nativeEvent.event);
            }}
          >
            <View className="min-h-11 flex-row items-center gap-2 rounded-full bg-subtle px-3.5">
              <Text className="shrink text-sm font-t3-medium text-foreground" numberOfLines={1}>
                {selectedName}
              </Text>
              <SymbolView
                name="chevron.down"
                size={11}
                type="monochrome"
                tintColorClassName="accent-icon-muted"
              />
            </View>
          </Menu>
        </View>
      </View>
      {showMac && selectedDestination ? (
        <MacHandoffModsSection query={query} appFilter={filter} />
      ) : null}
      <View>
        {visible.map((f) => {
          const local = editors.some((e) => e.id === f.app);
          return (
            <View
              key={f.key}
              className="flex-row items-center gap-3 border-b border-border-subtle py-4 last:border-b-0"
            >
              <Pressable
                className="flex-1 flex-row items-center gap-3 active:opacity-75"
                accessibilityRole="button"
                accessibilityLabel={gt`View ${{ name: f.title }} for ${{ app: f.name }}`}
                onPress={() => setOpened(f.key)}
              >
                <View style={{ width: 60, height: 60 }}>
                  <Image source={f.art} style={{ width: 51, height: 51 }} />
                  <View className="absolute bottom-0 right-0 rounded-lg bg-screen p-0.5">
                    <AppArtwork id={f.app} size={23} />
                  </View>
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  {filter === "all" ? (
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {appNames.get(f.app)}
                    </Text>
                  ) : null}
                  <Text className="text-base font-t3-bold text-foreground">{f.title}</Text>
                  <Text className="text-sm text-foreground-muted">{f.summary}</Text>
                </View>
              </Pressable>
              {local ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={disabled}
                  label={apps[f.app] ? gt`Open` : gt`Get`}
                  accessibilityLabel={gt`Open reference photos in ${{ name: f.name }}`}
                  onPress={async () => {
                    if (apps[f.app] || (await add(f.app)))
                      openEditor({ id: f.app, reference: true });
                  }}
                />
              ) : (
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`View`}
                  accessibilityLabel={gt`About ${{ name: f.title }}`}
                  onPress={() => setOpened(f.key)}
                />
              )}
            </View>
          );
        })}
        {!visible.length && !(showMac && hasMac) ? (
          <Text className="py-8 text-center text-foreground-muted">
            <T>No matching mods</T>
          </Text>
        ) : null}
      </View>
      <Button
        icon="plus"
        tone="secondary"
        label={gt`Create a mod`}
        onPress={() => setCreating(true)}
      />
      {detail ? (
        <Sheet title={detail.title} onClose={() => setOpened(null)}>
          <ScrollView contentContainerClassName="gap-4 p-5">
            <View className="flex-row items-center gap-2">
              <AppArtwork id={detail.app} size={32} />
              <Text className="font-t3-medium text-foreground">
                {gt`Requires ${{ app: detail.name }}`}
              </Text>
            </View>
            <Text className="text-base text-foreground">{detail.summary}</Text>
            <Text className="text-sm text-foreground-muted">
              {editors.some((e) => e.id === detail.app)
                ? gt`Open the photo panel in ${{ app: detail.name }} to choose a picture. Getting the app adds it to My Apps.`
                : detail.app === "t3"
                  ? gt`On your Mac, open T3 Code in Agent-Native and check Mods for this feature. Availability depends on the version installed.`
                  : gt`In Agent-Native on your Mac, open Mod Store and choose ${{ app: detail.name }} to review or manage this feature.`}
            </Text>
          </ScrollView>
        </Sheet>
      ) : null}
      {creating ? (
        <Sheet title={gt`Create a mod`} onClose={() => setCreating(false)}>
          <ScrollView contentContainerClassName="gap-4 p-5">
            <Button
              tone="primary"
              label={gt`Start from scratch`}
              onPress={() =>
                draft(
                  gt`Help me make a mod. Ask which app I want to change and what it should do. Show a preview before applying any changes.`,
                )
              }
            />
            <Text className="text-sm text-foreground-muted">
              <T>Or start with an editable prompt</T>
            </Text>
            {ideas.map((idea) => (
              <View key={idea.id} className="flex-row items-center gap-3">
                <AppArtwork id={idea.id} size={40} />
                <View className="flex-1">
                  <Text className="font-t3-medium text-foreground">{idea.title}</Text>
                  <Text className="text-sm text-foreground-muted">{idea.description}</Text>
                </View>
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Draft`}
                  accessibilityLabel={gt`Draft ${{ name: idea.title }}`}
                  onPress={() => draft(idea.prompt)}
                />
              </View>
            ))}
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
