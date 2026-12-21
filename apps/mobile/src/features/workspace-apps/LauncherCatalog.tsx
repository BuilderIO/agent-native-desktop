import { useOpenEditor } from "./useOpenEditor";
import type { PhoneApp, EnvironmentId } from "@t3tools/contracts";

import { T, useGT } from "gt-react-native";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Linking, Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { MacAppSources } from "./MacAppSources";
import { FeaturedApps } from "./FeaturedApps";
import { ModGallery } from "./ModGallery";
import { Menu } from "../../components/ui/Menu";

import { MacHandoffAppAction, MacHandoffDestinationBar } from "../mac-handoff";
import { AppArtwork } from "./AppArtwork";
import { AppTile } from "./AppsHomeSection";
import { desktopOnlyApps, editors, t3Web, webApps } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

const prefersMac = (id: string) =>
  Platform.OS === "ios" &&
  webApps.some((app) => app.id === id && "preferMac" in app && app.preferMac);

export type LauncherTab = "library" | "store" | "mods";

/** Home shows only saved apps and explicit additions. The Store also offers compatible websites. */
export function catalogEditors(
  macApps: readonly PhoneApp[],
  added?: Readonly<Record<string, unknown>>,
) {
  const saved = new Map(macApps.map((app) => [app.id, app]));
  return [
    ...Array.from(saved.values(), (app) => ({
      id: app.id,
      name: app.name,
      icon: webApps.find((web) => web.id === app.id)?.icon ?? "square.grid.2x2",
      url: "",
      category: "",
    })),
    ...webApps.filter((app) => !saved.has(app.id) && (!added || added[app.id])),
  ];
}

export function LauncherCatalog(props: {
  readonly children?: ReactNode;
  readonly macApps?: readonly PhoneApp[];
  readonly macId?: EnvironmentId | undefined;
  readonly tab: LauncherTab;
  readonly macName?: string | undefined;
  readonly query: string;
  readonly tileWidth: "20%" | "25%";
  readonly hasWorkspaceResults: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<string | null>(null);

  const openEditor = useOpenEditor();
  const { apps: hosted, change, disabled, failed, saving } = useLauncherEditors();
  const savedApps = props.macId ? (props.macApps ?? []) : [];
  const macApps = new Map(savedApps.map((app) => [app.id, app]));
  const apps = { ...hosted };
  for (const id of macApps.keys()) if (!apps[id]) apps[id] = "standard";
  const open = (id: string) => {
    const macApp = macApps.get(id);
    const macId = props.macId;
    openEditor(macApp && macId ? { id, macApp, macId } : { id });
  };
  const pending = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving the Store cancels navigation, not the preference write.
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );
  const toggleSources = (id: string) => {
    Keyboard.dismiss();
    setExpanded(expanded === id ? null : id);
  };
  const choose = async (id: string, website = false) => {
    if (pending.current || disabled) return;
    if (!website && macApps.has(id)) return open(id);
    if (!website && !hosted[id] && prefersMac(id)) return toggleSources(id);
    setExpanded(null);
    if (hosted[id]) return openEditor({ id });
    pending.current = id;
    const added = await change(id, "standard");
    if (pending.current !== id) return;
    pending.current = null;
    if (added) openEditor({ id });
  };
  const matches = catalogEditors(savedApps, props.tab === "library" ? hosted : undefined).filter(
    (app) => [app.name, app.category].some((value) => value.toLowerCase().includes(props.query)),
  );

  const desktopMatches = desktopOnlyApps.flatMap((app) => {
    if (macApps.has(app.id) || webApps.some((web) => web.id === app.id)) return [];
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
    if (!matches.length && !props.children)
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
          {matches.map((editor) => (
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
                onOpen={() => open(editor.id)}
                macName={macApps.has(editor.id) ? props.macName : undefined}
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
        <FeaturedApps installed={apps} disabled={disabled} onChoose={choose} />
      ) : null}
      {matches.length === 0 && desktopMatches.length === 0 && !props.hasWorkspaceResults ? (
        <Text className="py-8 text-center text-sm text-foreground-muted">
          <T>No matching apps</T>
        </Text>
      ) : null}
      {matches.length ? (
        <View>
          {matches.map((editor) => (
            <View
              key={editor.id}
              className="gap-2 border-b border-border-subtle py-3 last:border-b-0"
            >
              <View className="flex-row items-center gap-3">
                <AppArtwork id={editor.id} icon={editor.icon} size={46} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-foreground">{editor.name}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {macApps.has(editor.id) ? (
                      props.macName
                    ) : expanded === editor.id || (!hosted[editor.id] && prefersMac(editor.id)) ? (
                      gt`Use Mac app`
                    ) : editor.id === t3Web.id ? (
                      <T>
                        T3 Code’s web app. Connect separately. Agent-Native is independent of T3
                        Tools.
                      </T>
                    ) : (
                      new URL(editor.url).host
                    )}
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  {hosted[editor.id] && !macApps.has(editor.id) ? (
                    <Menu
                      accessibilityLabel={gt`Options for ${{ name: editor.name }}`}
                      shouldOpenOnLongPress={false}
                      actions={[
                        ...(Platform.OS === "ios"
                          ? [{ id: "mac", title: gt`Use Mac app`, image: "laptopcomputer" }]
                          : []),
                        ...(editors.some(({ id }) => id === editor.id)
                          ? [
                              {
                                id: "reference",
                                title: gt`Show reference photo`,
                                image: "photo",
                              },
                              {
                                id: "guides",
                                title:
                                  hosted[editor.id] === "guides"
                                    ? gt`Hide composition guides`
                                    : gt`Show composition guides`,
                                image: "square.grid.2x2",
                                attributes: { disabled },
                              },
                            ]
                          : []),
                        {
                          id: "remove",
                          title: gt`Remove from My Apps`,
                          image: "trash",
                          attributes: { destructive: true, disabled },
                        },
                      ]}
                      onPressAction={({ nativeEvent }) => {
                        if (nativeEvent.event === "mac") toggleSources(editor.id);
                        if (nativeEvent.event === "reference")
                          openEditor({ id: editor.id, reference: true });
                        if (nativeEvent.event === "guides")
                          void change(
                            editor.id,
                            hosted[editor.id] === "guides" ? "standard" : "guides",
                          );
                        if (nativeEvent.event === "remove") void change(editor.id, null);
                      }}
                    >
                      <View className="size-[44px] items-center justify-center rounded-full bg-subtle">
                        <SymbolView
                          name="ellipsis"
                          size={14}
                          tintColorClassName="accent-icon"
                          type="monochrome"
                        />
                      </View>
                    </Menu>
                  ) : null}
                  <View>
                    <Button
                      loading={saving === editor.id}
                      tone={apps[editor.id] ? "secondary" : "primary"}
                      label={
                        expanded === editor.id ? gt`Cancel` : apps[editor.id] ? gt`Open` : gt`Get`
                      }
                      accessibilityLabel={
                        expanded === editor.id
                          ? gt`Cancel`
                          : apps[editor.id]
                            ? gt`Open ${{ name: editor.name }}`
                            : gt`Get ${{ name: editor.name }}`
                      }
                      disabled={disabled}
                      onPress={() =>
                        expanded === editor.id ? setExpanded(null) : void choose(editor.id)
                      }
                    />
                  </View>
                </View>
              </View>
              {expanded === editor.id ? (
                <MacAppSources
                  id={editor.id}
                  name={editor.name}
                  disabled={disabled}
                  onWebsite={() => void choose(editor.id, true)}
                  onSelect={(mac, macApp) => {
                    setExpanded(null);
                    openEditor({ id: editor.id, macId: mac.environmentId, macApp });
                  }}
                />
              ) : null}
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
