import { useOpenEditor } from "./useOpenEditor";
import type { PhoneApp, EnvironmentId } from "@t3tools/contracts";

import { T, useGT } from "gt-react-native";
import { Fragment, useState, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FeaturedApps } from "./FeaturedApps";
import { ModGallery } from "./ModGallery";
import { Menu } from "../../components/ui/Menu";

import { MacHandoffAppAction, MacHandoffDestinationBar } from "../mac-handoff";
import { AppArtwork } from "./AppArtwork";
import { AppTile } from "./AppsHomeSection";
import { desktopOnlyApps, editors, t3Web } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

export type LauncherTab = "library" | "store" | "mods";

function matchesT3(query: string) {
  return "t3 code".includes(query);
}

/** Use one identity for each tile. A saved copy takes the place of the web app. */
export function libraryEditors(
  macApps: readonly PhoneApp[],
  hosted: Readonly<Record<string, unknown>>,
  includePosthog: boolean,
) {
  const saved = new Set(macApps.map((app) => app.id));
  return [
    ...macApps.map((app) => ({
      ...app,
      icon: app.id === "t3" ? "code" : "square.grid.2x2",
      url: "",
      category: app.id === "posthog" ? "Analytics" : "",
    })),
    ...(!saved.has("t3") ? [t3Web] : []),
    ...(includePosthog && !saved.has("posthog")
      ? [{ id: "posthog", name: "PostHog", url: "", icon: "posthog", category: "Analytics" }]
      : []),
    ...editors.filter((app) => hosted[app.id] && !saved.has(app.id)),
  ];
}

export function LauncherCatalog(props: {
  readonly children?: ReactNode;
  readonly macApps?: readonly PhoneApp[];
  readonly macId?: EnvironmentId | undefined;
  readonly tab: LauncherTab;
  readonly onPosthogSetup?: () => void;
  readonly query: string;
  readonly tileWidth: "20%" | "25%";
  readonly hasWorkspaceResults: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<string | null>(null);

  const openEditor = useOpenEditor();
  const { apps: hosted, change, disabled, failed } = useLauncherEditors();
  const macApps = new Map(props.macApps?.map((app) => [app.id, app]));
  const apps = { ...hosted };
  for (const id of macApps.keys()) if (!apps[id]) apps[id] = "standard";
  const open = (id: string) => {
    const macApp = macApps.get(id);
    const macId = props.macId;
    openEditor(macApp && macId ? { id, macApp, macId } : { id });
  };
  const matches = editors.filter((app) =>
    [app.name, app.category].some((value) => value.toLowerCase().includes(props.query)),
  );

  const desktopMatches = desktopOnlyApps.flatMap((app) => {
    if (app.id === "t3" || app.id === "posthog") return [];
    const tagline =
      "alternative" in app && app.alternative
        ? gt`Open source ${{ product: app.alternative }} alternative`
        : undefined;
    const terms = [app.name, app.category, ...("aliases" in app && app.aliases ? app.aliases : [])];
    if (tagline) terms.push(tagline, app.summary);
    return terms.some((value) => value.toLowerCase().includes(props.query))
      ? [{ ...app, tagline }]
      : [];
  });
  const error = failed ? (
    <Text className="text-sm text-danger">
      <T>Could not save your changes.</T>
    </Text>
  ) : null;

  if (props.tab === "library") {
    const phoneApps = libraryEditors(
      props.macApps ?? [],
      hosted,
      Boolean(props.onPosthogSetup),
    ).filter((app) =>
      [app.name, app.category].some((value) => value.toLowerCase().includes(props.query)),
    );
    if (!phoneApps.length && !props.children)
      return props.hasWorkspaceResults ? (
        error
      ) : (
        <Text className="py-8 text-center text-sm text-foreground-muted">
          <T>No matching apps</T>
        </Text>
      );
    return (
      <>
        {error}
        <View className="-mx-1.5 flex-row flex-wrap">
          {phoneApps.map((editor) => (
            <View
              key={editor.id}
              style={{ width: props.tileWidth }}
              className="items-center py-2.5"
            >
              <AppTile
                macId={macApps.has(editor.id) ? props.macId : undefined}
                app={{
                  app: editor.id,
                  name: editor.name,
                  baseUrl: editor.url,
                  icon: editor.icon,
                  ready: true,
                }}
                onOpen={() =>
                  editor.id === "posthog" && !macApps.has(editor.id)
                    ? props.onPosthogSetup?.()
                    : open(editor.id)
                }
              />
            </View>
          ))}
          {props.children}
        </View>
      </>
    );
  }

  if (props.tab === "mods") {
    return (
      <>
        {error}
        <ModGallery
          searchField={props.children}
          query={props.query}
          apps={apps}
          disabled={disabled}
          add={(id) => change(id, "standard")}
        />
      </>
    );
  }

  return (
    <>
      {error}
      {!props.query && props.tileWidth === "20%" ? (
        <FeaturedApps
          installed={apps}
          disabled={disabled}
          onChoose={(id) => (id === "t3" || apps[id] ? open(id) : void change(id, "standard"))}
        />
      ) : null}
      {matchesT3(props.query) ? (
        <View className="flex-row items-center gap-3 py-2">
          <AppArtwork id="t3" size={46} />
          <View className="flex-1 gap-1">
            <Text className="font-t3-medium text-foreground">T3 Code</Text>
            <Text className="text-xs text-foreground-muted">
              {macApps.has("t3") ? (
                <T>Open the copy you saved on your Mac.</T>
              ) : (
                <T>
                  T3 Code’s web app. Connect separately. Agent-Native is independent of T3 Tools.
                </T>
              )}
            </Text>
          </View>
          <Button
            label={gt`Open`}
            tone="secondary"
            size="compact"
            accessibilityLabel={gt`Open T3 Code`}
            onPress={() => open("t3")}
          />
        </View>
      ) : null}
      {props.onPosthogSetup && "posthog analytics".includes(props.query) ? (
        <View className="flex-row items-center gap-3 py-2">
          <AppArtwork id="posthog" size={46} />
          <Text className="flex-1 font-t3-medium text-foreground">PostHog</Text>
          <Button
            size="compact"
            tone="secondary"
            label={gt`Open`}
            accessibilityLabel={gt`Open ${{ name: "PostHog" }}`}
            onPress={macApps.has("posthog") ? () => open("posthog") : props.onPosthogSetup}
          />
        </View>
      ) : null}
      {!matchesT3(props.query) &&
      !(props.onPosthogSetup && "posthog analytics".includes(props.query)) &&
      matches.length === 0 &&
      desktopMatches.length === 0 &&
      !props.hasWorkspaceResults ? (
        <Text className="py-8 text-center text-sm text-foreground-muted">
          <T>No matching apps</T>
        </Text>
      ) : null}
      {matches.length ? (
        <View>
          <Text className="text-xl font-t3-bold text-foreground">
            <T>Creative apps</T>
          </Text>
          <Text className="mb-1 mt-1 text-sm text-foreground-muted">
            <T>Get adds a web app to My Apps. Internet required.</T>
          </Text>
          {matches.map((editor) => (
            <View
              key={editor.id}
              className="flex-row items-center gap-3 border-b border-border-subtle py-3 last:border-b-0"
            >
              <AppArtwork id={editor.id} icon={editor.icon} size={46} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-medium text-foreground">{editor.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {new URL(editor.url).host}
                </Text>
              </View>
              {hosted[editor.id] ? (
                <Menu
                  accessibilityLabel={gt`Options for ${{ name: editor.name }}`}
                  shouldOpenOnLongPress={false}
                  actions={[
                    {
                      id: "remove",
                      title: gt`Remove from My Apps`,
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
                label={apps[editor.id] ? gt`Open` : gt`Get`}
                accessibilityLabel={
                  apps[editor.id]
                    ? gt`Open ${{ name: editor.name }}`
                    : gt`Get ${{ name: editor.name }}`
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
      {desktopMatches.length ? (
        <View className="gap-2">
          <View>
            <Text className="text-xl font-t3-bold text-foreground">
              <T>On desktop</T>
            </Text>
            <Text className="mb-1 mt-1 text-sm text-foreground-muted">
              <T>Tap an app for details and available Mac actions.</T>
            </Text>
          </View>
          <MacHandoffDestinationBar />
          <View className="-mx-1.5 flex-row flex-wrap">
            {desktopMatches.map((app, index) => {
              const columns = props.tileWidth === "20%" ? 5 : 4;
              const row = index - (index % columns);
              const selected = desktopMatches
                .slice(row, row + columns)
                .find((item) => item.id === expanded);
              return (
                <Fragment key={app.id}>
                  <View style={{ width: props.tileWidth }} className="py-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`About ${{ name: app.name }}`}
                      accessibilityState={{ expanded: app.id === expanded }}
                      className="items-center gap-1.5 active:opacity-75"
                      onPress={() => setExpanded(expanded === app.id ? null : app.id)}
                    >
                      <AppArtwork id={app.id} size={52} />
                      <Text
                        className="text-center text-2xs font-t3-medium text-foreground"
                        numberOfLines={2}
                      >
                        {app.name}
                      </Text>
                      {app.tagline ? (
                        <Text className="text-center text-2xs text-foreground-muted">
                          {app.tagline}
                        </Text>
                      ) : null}
                    </Pressable>
                  </View>
                  {selected &&
                  (index % columns === columns - 1 || index === desktopMatches.length - 1) ? (
                    <View className="w-full px-1.5 py-2">
                      <View className="gap-2 rounded-2xl bg-card p-3">
                        <Text className="font-t3-bold text-foreground">{selected.name}</Text>
                        {selected.tagline ? (
                          <Text className="text-sm text-foreground">{selected.tagline}</Text>
                        ) : null}
                        <Text className="text-sm text-foreground-muted">{selected.summary}</Text>
                        <View className="flex-row flex-wrap items-center gap-2">
                          <MacHandoffAppAction appId={selected.id} appName={selected.name} />
                          <Button
                            size="compact"
                            tone="text"
                            label={gt`Source`}
                            accessibilityLabel={gt`View ${{ name: selected.name }} source`}
                            onPress={() => void Linking.openURL(selected.source).catch(() => {})}
                          />
                        </View>
                      </View>
                    </View>
                  ) : null}
                </Fragment>
              );
            })}
          </View>
        </View>
      ) : null}
    </>
  );
}
