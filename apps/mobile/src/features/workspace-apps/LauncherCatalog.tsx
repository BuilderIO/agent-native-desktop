import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { SettingsSection } from "../settings/components/SettingsSection";
import { AppGlyph } from "./AppGlyph";
import { AppTile } from "./AppsHomeSection";
import { CompositionGuides } from "./CompositionGuides";
import { editors } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

export type LauncherTab = "library" | "store" | "mods";

export function LauncherCatalog(props: {
  readonly tab: LauncherTab;
  readonly query: string;
  readonly tileWidth: "20%" | "25%";
  readonly hasWorkspaceResults: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const showUnavailable = expanded || props.query !== "";
  const navigation = useNavigation();
  const { apps, change, disabled, failed } = useLauncherEditors();
  const open = (id: string) => navigation.navigate("LauncherEditor", { id });
  const matches = editors.filter((app) =>
    [app.name, app.category].some((value) => value.toLowerCase().includes(props.query)),
  );
  const available = matches.filter((app) => app.url);
  const installed = available.filter((app) => apps[app.id]);
  const unavailable = matches.filter((app) => !app.url);
  const error = failed ? (
    <Text className="text-sm text-danger">
      <T>Could not save your changes.</T>
    </Text>
  ) : null;

  if (props.tab === "library") {
    if (installed.length === 0 && props.hasWorkspaceResults) return error;
    return (
      <>
        {error}
        {installed.length ? (
          <View className="gap-2">
            <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
              <T>Added from the App Store</T>
            </Text>
            <View className="-mx-1.5 flex-row flex-wrap">
              {installed.map((editor) => (
                <View
                  key={editor.id}
                  style={{ width: props.tileWidth }}
                  className="items-center py-2.5"
                >
                  <AppTile
                    app={{
                      app: editor.id,
                      name: editor.name,
                      baseUrl: editor.url,
                      icon: editor.icon,
                      ready: true,
                    }}
                    onOpen={() => open(editor.id)}
                  />
                </View>
              ))}
            </View>
          </View>
        ) : (
          <Text className="py-8 text-center text-sm text-foreground-muted">
            <T>No matching apps</T>
          </Text>
        )}
      </>
    );
  }

  if (props.tab === "mods") {
    return (
      <>
        <View className="gap-2">
          <View className="mb-2 h-28 items-center justify-center overflow-hidden rounded-2xl bg-subtle">
            <AppGlyph size={38} icon="hexagon" />
            <CompositionGuides />
          </View>
          <Text className="text-xl font-t3-bold text-foreground">
            <T>Composition guides</T>
          </Text>
          <Text className="text-sm leading-normal text-foreground-muted">
            <T>
              Overlay a rule-of-thirds grid without changing your file. Turning it on adds the app
              to My Apps.
            </T>
          </Text>
        </View>
        {error}
        <SettingsSection>
          {available.map((editor) => (
            <View key={editor.id} className="flex-row items-center pr-3">
              <View className="min-w-0 flex-1">
                <ListToggleRow
                  label={editor.name}
                  value={apps[editor.id] === "guides"}
                  disabled={disabled}
                  onValueChange={(enabled) =>
                    void change(editor.id, enabled ? "guides" : "standard")
                  }
                />
              </View>
              {apps[editor.id] ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt("Open")}
                  accessibilityLabel={gt("Open {name}", { name: editor.name })}
                  onPress={() => open(editor.id)}
                />
              ) : null}
            </View>
          ))}
        </SettingsSection>
      </>
    );
  }

  return (
    <>
      {error}
      {matches.length === 0 && !props.hasWorkspaceResults ? (
        <Text className="py-8 text-center text-sm text-foreground-muted">
          <T>No matching apps</T>
        </Text>
      ) : null}
      {available.length ? (
        <View>
          <Text className="text-xl font-t3-bold text-foreground">
            <T>Creative apps</T>
          </Text>
          <Text className="mb-1 mt-1 text-sm text-foreground-muted">
            <T>Get adds a web app to My Apps. Internet required.</T>
          </Text>
          {available.map((editor) => (
            <View
              key={editor.id}
              className="flex-row items-center gap-3 border-b border-border-subtle py-3 last:border-b-0"
            >
              <AppGlyph icon={editor.icon} size={26} variant="badge" badgeSize={46} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-medium text-foreground">{editor.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {new URL(editor.url).host}
                </Text>
              </View>
              {apps[editor.id] ? (
                <Menu
                  accessibilityLabel={gt("Options for {name}", { name: editor.name })}
                  shouldOpenOnLongPress={false}
                  actions={[
                    {
                      id: "remove",
                      title: gt("Remove from My Apps"),
                      image: "trash",
                      attributes: { destructive: true, disabled },
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "remove") void change(editor.id, null);
                  }}
                >
                  <View className="size-10 items-center justify-center rounded-full bg-subtle">
                    <SymbolView
                      name="ellipsis"
                      size={14}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                  </View>
                </Menu>
              ) : null}
              <Button
                size="compact"
                tone={apps[editor.id] ? "secondary" : "primary"}
                label={apps[editor.id] ? gt("Open") : gt("Get")}
                accessibilityLabel={
                  apps[editor.id]
                    ? gt("Open {name}", { name: editor.name })
                    : gt("Get {name}", { name: editor.name })
                }
                disabled={disabled}
                onPress={() =>
                  apps[editor.id] ? open(editor.id) : void change(editor.id, "standard")
                }
              />
            </View>
          ))}
        </View>
      ) : null}
      {unavailable.length ? (
        <View className="gap-3">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showUnavailable }}
            disabled={props.query !== ""}
            onPress={() => setExpanded(!expanded)}
            className="min-h-11 flex-row items-center justify-between rounded-xl bg-subtle px-3 active:opacity-70"
          >
            <Text className="text-sm font-t3-medium text-foreground-muted">
              <T>Unavailable on this device</T>
            </Text>
            {props.query === "" ? (
              <SymbolView
                name={expanded ? "chevron.up" : "chevron.down"}
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            ) : null}
          </Pressable>
          {showUnavailable &&
            unavailable.map((editor) => (
              <View key={editor.id} className="flex-row items-center gap-3">
                <AppGlyph icon={editor.icon} size={20} variant="badge" badgeSize={36} />
                <Text className="font-t3-medium text-foreground-muted">{editor.name}</Text>
              </View>
            ))}
        </View>
      ) : null}
    </>
  );
}
