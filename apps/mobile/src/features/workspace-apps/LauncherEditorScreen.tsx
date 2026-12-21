import { EditorLaunch } from "./EditorLaunch";
import type { EditorTarget } from "./editorCompanion";
import type { EnvironmentId } from "@t3tools/contracts";
import { MacAppView } from "./MacApps";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { Image } from "expo-image";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { IconButton } from "../../components/ui/IconButton";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentSessionId } from "../../state/session";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { allowsAppViewNavigation } from "./appViewNavigation";
import { CompositionGuides } from "./CompositionGuides";
import { launcherEnabled } from "./launcherEnabled";
import { editors, t3Web } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

async function editOnMac(macId: EnvironmentId, text: string) {
  const { openMacAppTask } = await import("../prompt-links/newTaskPromptLink");
  await openMacAppTask(macId, text);
}

async function chooseReference() {
  const end = beginForegroundHandoff();
  try {
    const picker = await import("expo-image-picker");
    const result = await picker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      base64: false,
      exif: false,
    });
    return result.canceled ? null : result.assets[0]?.uri;
  } catch {
    return false;
  } finally {
    end();
  }
}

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

  const { apps, change, failed, disabled, choices, remember } = useLauncherEditors();
  const isT3 = params.id === t3Web.id;
  const hosted = !launcherEnabled
    ? undefined
    : isT3
      ? t3Web
      : editors.find((entry) => entry.id === params.id);
  const { id, macId } = params;
  const macApp = launcherEnabled && macId && params.macApp?.id === id ? params.macApp : undefined;
  const session = useEnvironmentSessionId(macId ?? null);
  const choice = choices[id];
  const [website, setWebsite] = useState(
    !!(onClose && hosted && choice?.environmentId === macId && choice?.website),
  );
  const [unavailable, setUnavailable] = useState(false);
  const selectWebsite = (useWeb: boolean) => {
    setWebsite(useWeb);
    setUnavailable(false);
    if (onClose && useWeb && macApp && macId && session)
      void remember(id, {
        environmentId: macId,
        sessionId: session,
        mac: choice?.environmentId === macId ? choice.mac : gt`Mac`,
        name: macApp.name,
        website: true,
      });
  };
  const editor = hosted ?? macApp;
  const mode = isT3 ? "standard" : (apps[id] ?? (macApp ? "standard" : undefined));
  const guides = mode === "guides";
  const [showReference, setShowReference] = useState(params.reference ?? false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState(false);
  const [picking, setPicking] = useState(false);
  async function pickPhoto() {
    if (picking) return;
    setPicking(true);
    setPhotoError(false);
    const result = await chooseReference();
    if (result === false) setPhotoError(true);
    else if (result) setPhoto(result);
    setPicking(false);
  }

  const actions =
    hosted && mode && !isT3
      ? [
          {
            accessibilityLabel: showReference ? gt`Hide reference photo` : gt`Show reference photo`,
            icon: "photo" as const,
            selected: showReference,
            onPress: () => setShowReference(!showReference),
          },
          {
            accessibilityLabel: guides ? gt`Hide composition guides` : gt`Show composition guides`,
            icon: "square.grid.2x2" as const,
            selected: guides,
            disabled,
            onPress: () => void change(hosted.id, guides ? "standard" : "guides"),
          },
        ]
      : [];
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
                      ...(hosted
                        ? [
                            {
                              id: "source",
                              title: website ? gt`Use Mac app` : gt`Use website`,
                              onPress: () => selectWebsite(!website),
                            },
                          ]
                        : []),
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
          actions={actions}
        />
      ) : null}
      <View className="flex-1" style={margin}>
        {!onClose && actions.length > 0 ? (
          <View className="flex-row items-center justify-end gap-2 px-3 py-1">
            {actions.map((action) => (
              <IconButton key={action.icon} {...action} />
            ))}
          </View>
        ) : null}
        {!onClose && website && macApp ? (
          <Button
            size="compact"
            tone="text"
            label={gt`Use Mac app`}
            onPress={() => selectWebsite(false)}
          />
        ) : null}
        {failed ? (
          <AppText className="m-3 text-sm text-danger">
            <T>Could not save your changes.</T>
          </AppText>
        ) : null}
        {!editor || !mode ? (
          <AppText className="m-6 text-sm text-foreground-muted">
            <T>This app cannot be shown.</T>
          </AppText>
        ) : unavailable ? (
          <View className="flex-1 items-center justify-center gap-3 px-5">
            <AppText className="text-center text-sm text-foreground-muted">
              {gt`Could not load ${{ name: editor.name }}. Check your connection and try again.`}
            </AppText>
            <View>
              <Button label={gt`Try again`} onPress={() => setUnavailable(false)} />
            </View>
          </View>
        ) : (
          <View className="flex-1">
            {!isT3 && showReference ? (
              <View className="gap-2 bg-card px-3 py-2">
                {photo ? (
                  <Image
                    source={{ uri: photo }}
                    contentFit="contain"
                    style={{ height: 138 }}
                    accessibilityLabel={gt`Reference photo`}
                  />
                ) : null}
                {photoError ? (
                  <AppText className="text-sm text-danger">
                    <T>Could not open that photo. Try another image.</T>
                  </AppText>
                ) : null}
                <View className="flex-row items-center justify-between">
                  <AppText className="text-sm font-t3-medium text-foreground">
                    <T>Reference photo</T>
                  </AppText>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={picking}
                    label={photo ? gt`Replace` : gt`Choose photo`}
                    onPress={() => void pickPhoto()}
                  />
                  {photo ? (
                    <Button
                      size="compact"
                      tone="text"
                      label={gt`Remove`}
                      onPress={() => setPhoto(null)}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}
            {/* Third-party editors never receive the workspace bridge, chat context or sign-in headers. */}
            {macApp && macId && !website ? (
              <MacAppView
                key={JSON.stringify([macId, id])}
                visible={visible}
                app={macApp}
                macId={macId}
                onWebsite={hosted ? () => selectWebsite(true) : undefined}
              />
            ) : hosted ? (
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
            ) : null}
            {guides ? <CompositionGuides /> : null}
          </View>
        )}
      </View>
    </View>
  );
}
