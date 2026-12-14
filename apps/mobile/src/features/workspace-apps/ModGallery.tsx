import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { MacHandoffModsSection } from "../mac-handoff";
import { AppArtwork } from "./AppArtwork";
import { editors, type LauncherApps } from "./launcherEditors";

export function ModGallery({
  query,
  apps,
  disabled,
  add,
}: {
  query: string;
  apps: LauncherApps;
  disabled: boolean;
  add: (id: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const ideas = [
    {
      id: "figcraft",
      app: "FigCraft",
      title: gt("Classic toolbar"),
      description: gt("Move tools to the top and fit more layers in the sidebar."),
      prompt: gt(
        "In FigCraft, dock the toolbar above the canvas and make layer rows more compact. Keep flyouts, shortcuts and undo working. Show me a preview before keeping the change.",
      ),
    },
    {
      id: "photocraft",
      app: "PhotoCraft",
      title: gt("Before and after"),
      description: gt("Drag a divider to compare your edit with a pinned history state."),
      prompt: gt(
        "In PhotoCraft, let me pin a history state and drag a divider to compare it with the current image. Keep zoom and pan in sync. Exiting comparison should leave my layers and history untouched.",
      ),
    },
    {
      id: "excalidraw",
      app: "Excalidraw",
      title: gt("Code window"),
      description: gt("Edit syntax-highlighted code directly on the canvas."),
      prompt: gt(
        "Add a resizable code window to Excalidraw with syntax highlighting and editable file tabs. Preserve my code when saving and reopening. Verify undo and show me the preview.",
      ),
    },
  ];
  const matches = (...values: string[]) =>
    values.some((value) => value.toLowerCase().includes(query));
  const reference = gt("Pin a reference photo");
  const compatible = editors.filter((editor) => matches(editor.name, reference));
  const filtered = ideas.filter((idea) => matches(idea.title, idea.app, idea.description));
  const draft = (prompt: string) => navigation.navigate("NewTaskProject", { prompt });
  return (
    <>
      {compatible.length ? (
        <View className="gap-3 rounded-2xl border border-border bg-card p-4">
          <Text className="text-xs font-t3-medium text-primary-text">
            <T>On this device</T>
          </Text>
          <View className="gap-1">
            <Text className="text-xl font-t3-bold text-foreground">{reference}</Text>
            <Text className="text-sm text-foreground-muted">
              <T>
                Keep a photo in view while you draw. It stays outside the canvas and your export.
              </T>
            </Text>
          </View>
          {compatible.map((editor) => (
            <View key={editor.id} className="flex-row items-center gap-3">
              <AppArtwork id={editor.id} icon={editor.icon} size={38} />
              <Text className="flex-1 font-t3-medium text-foreground">{editor.name}</Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={disabled}
                label={apps[editor.id] ? gt("Open") : gt("Get")}
                accessibilityLabel={gt("Open reference photos in {name}", { name: editor.name })}
                onPress={async () => {
                  if (apps[editor.id] || (await add(editor.id)))
                    navigation.navigate("LauncherEditor", { id: editor.id, reference: true });
                }}
              />
            </View>
          ))}
        </View>
      ) : null}
      <MacHandoffModsSection query={query} />
      {filtered.length ? (
        <View className="gap-1">
          <Text className="text-xl font-t3-bold text-foreground">
            <T>Mod ideas</T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            <T>Start with an editable prompt for a desktop app.</T>
          </Text>
          {filtered.map((idea) => (
            <View
              key={idea.id}
              className="flex-row items-center gap-3 border-b border-border-subtle py-3 last:border-b-0"
            >
              <AppArtwork id={idea.id} size={46} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-xs text-foreground-muted">{idea.app}</Text>
                <Text className="font-t3-bold text-foreground">{idea.title}</Text>
                <Text className="text-sm text-foreground-muted">{idea.description}</Text>
              </View>
              <Button
                size="compact"
                tone="secondary"
                label={gt("Draft")}
                accessibilityLabel={gt("Draft {name}", { name: idea.title })}
                onPress={() => draft(idea.prompt)}
              />
            </View>
          ))}
        </View>
      ) : null}
      <Button
        icon="plus"
        tone="secondary"
        label={gt("Create a mod")}
        accessibilityLabel={gt("Create a mod")}
        onPress={() =>
          draft(
            gt(
              "Help me make a mod. Ask which app I want to change and what it should do. Show a preview before applying any changes.",
            ),
          )
        }
      />
    </>
  );
}
