import { useControlTheme } from "../../components/ui/useControlTheme";
import { EDITOR_BACKGROUND_SCRIPT } from "./appPageReveal";
import { setAppBackgroundColor } from "./appViewSurface";
import { EditorLaunch } from "./EditorLaunch";
import { editOnMac, editorApp, type EditorTarget } from "./editorCompanion";
import { AppPage, MacAppView, MacWaiting } from "./MacApps";
import { WEB_COPY } from "./macLibrary";
import { useLibrary } from "./useLibrary";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { usePairedMacs } from "../mac-handoff/macHandoffState";
import { allowsAppViewNavigation } from "./appViewNavigation";
import { launcherEnabled } from "./launcherEnabled";
import { webApps } from "./launcherEditors";

export function LauncherEditorScreen({ route }: StaticScreenProps<EditorTarget>) {
  const navigation = useNavigation();
  const top = useBarOverlap();
  const insets = useSafeAreaInsets();
  return (
    <LauncherEditor
      margin={{ marginTop: top, marginBottom: insets.bottom }}
      params={route.params}
      visible
      onClose={() => navigation.goBack()}
    />
  );
}

export function LauncherEditor({
  params,
  onClose,
  visible,
  margin,
}: {
  margin?: { marginTop: number; marginBottom: number };
  params: EditorTarget;
  onClose?: () => void;
  visible: boolean;
}) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const key = editorApp(params).baseUrl;
  const hosted = launcherEnabled ? webApps.find((entry) => entry.id === params.id) : undefined;
  const { id, macId } = params;
  const macApp = launcherEnabled && macId && params.macApp?.id === id ? params.macApp : undefined;
  const { apps, add, pick } = useLibrary();
  const listing = apps.find((entry) => entry.id === id);
  const needsMac = !macApp && listing?.source.kind === "needs-mac";
  const macs = usePairedMacs().destinations;
  const customizable = listing?.customizable;
  const customizeOffline =
    customizable !== undefined &&
    !macs.some((mac) => mac.environmentId === customizable.environmentId && mac.online);
  const editor = macApp ?? hosted ?? listing;
  const [unavailable, setUnavailable] = useState(false);
  return (
    <View className="flex-1 bg-screen">
      {onClose ? (
        <AppBar
          title={editor?.name ?? gt`App`}
          menus={
            macApp && macId
              ? [
                  {
                    title: gt`App options`,
                    icon: "ellipsis",
                    items: [
                      {
                        id: "edit",
                        title: gt`Edit app`,
                        onPress: async () => {
                          await editOnMac(
                            macId,
                            gt`Edit my saved Agent Native app (${{ id }}) on this Mac. Keep my existing changes and let me try it before saving. I want to…`,
                          );
                        },
                      },
                    ],
                  },
                ]
              : []
          }
          onClose={onClose}
          closeAccessibilityLabel={gt`Back to Apps`}
        />
      ) : null}
      <View className="flex-1" style={margin}>
        {!editor ? (
          <AppText className="m-6 text-sm text-foreground-muted">
            <T>This app cannot be shown.</T>
          </AppText>
        ) : macApp && macId ? (
          // Third-party editors never receive the workspace bridge, chat context or sign-in headers.
          <MacAppView
            key={JSON.stringify([macId, id])}
            visible={visible}
            app={macApp}
            macId={macId}
            onPageColor={(color) => setAppBackgroundColor(key, color, colorScheme)}
          />
        ) : needsMac && customizable && customizeOffline ? (
          <MacWaiting
            id={id}
            appName={editor.name}
            macId={customizable.environmentId}
            macName={customizable.macName}
            visible={visible}
          />
        ) : needsMac ? (
          <AppPage
            id={id}
            title={
              customizable
                ? gt`Customize ${{ app: editor.name }} on ${{ mac: customizable.macName }}`
                : macs.length
                  ? gt`Set up ${{ app: editor.name }} on your Mac`
                  : gt`${{ app: editor.name }} needs your Mac`
            }
          >
            <View className="items-center gap-2">
              {customizable ? (
                <Button
                  tone="primary"
                  label={gt`Customize on Mac`}
                  onPress={() =>
                    void editOnMac(
                      customizable.environmentId,
                      gt`Customize ${{ app: editor.name }} so I can open it on my phone.`,
                    )
                  }
                />
              ) : macs.length ? null : (
                <Button
                  tone="primary"
                  label={gt`Connect Mac`}
                  onPress={() =>
                    rootNavigationRef.navigate("SettingsEnvironmentNew", { fromApps: true })
                  }
                />
              )}
              {hosted ? (
                <Button
                  tone="text"
                  label={gt`Open website`}
                  onPress={() => {
                    void add(id);
                    void pick(id, WEB_COPY);
                  }}
                />
              ) : null}
            </View>
          </AppPage>
        ) : !hosted ? (
          <AppText className="m-6 text-sm text-foreground-muted">
            <T>This app cannot be shown.</T>
          </AppText>
        ) : unavailable ? (
          <AppPage id={id} title={gt`Couldn’t open ${{ app: editor.name }}`}>
            <Button tone="primary" label={gt`Try again`} onPress={() => setUnavailable(false)} />
          </AppPage>
        ) : (
          <EditorLaunch key={hosted.url} id={editor.id} onTimeout={() => setUnavailable(true)}>
            {(ready) => (
              <WebView<object>
                style={{ flex: 1, backgroundColor: "transparent" }}
                containerStyle={{ flex: 1, backgroundColor: "transparent" }}
                source={{ uri: hosted.url }}
                // Pass every scheme to our origin check. WebView hands excluded ones to the OS.
                originWhitelist={["*"]}
                onShouldStartLoadWithRequest={(request) =>
                  allowsAppViewNavigation(request.url, hosted.url, request.isTopFrame)
                }
                onOpenWindow={() => undefined}
                sharedCookiesEnabled={false}
                thirdPartyCookiesEnabled={false}
                javaScriptCanOpenWindowsAutomatically={false}
                allowFileAccess={false}
                mixedContentMode="never"
                automaticallyAdjustContentInsets={false}
                injectedJavaScript={EDITOR_BACKGROUND_SCRIPT}
                onMessage={({ nativeEvent: { data } }) => {
                  // This is the entire public site's message interface. No commands or replies.
                  if (typeof data === "string" && /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(data))
                    setAppBackgroundColor(key, data, colorScheme);
                }}
                onLoad={ready}
                onError={() => setUnavailable(true)}
                onHttpError={(event) => {
                  if (event.nativeEvent.url === hosted.url) setUnavailable(true);
                }}
                onContentProcessDidTerminate={() => setUnavailable(true)}
                onRenderProcessGone={() => setUnavailable(true)}
              />
            )}
          </EditorLaunch>
        )}
      </View>
    </View>
  );
}
