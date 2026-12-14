import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { Image } from "expo-image";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { allowsAppViewNavigation } from "./appViewNavigation";
import { CompositionGuides } from "./CompositionGuides";
import { launcherEnabled } from "./launcherEnabled";
import { editors, t3Web } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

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

export function LauncherEditorScreen({
  route,
}: StaticScreenProps<{ id: string; reference?: boolean }>) {
  const navigation = useNavigation();
  const gt = useGT();
  const top = useBarOverlap();
  const insets = useSafeAreaInsets();
  const { apps, change, failed, disabled } = useLauncherEditors();
  const isT3 = route.params.id === t3Web.id;
  const editor = !launcherEnabled
    ? undefined
    : isT3
      ? t3Web
      : editors.find((entry) => entry.id === route.params.id);
  const mode = isT3 ? "standard" : editor && apps[editor.id];
  const guides = mode === "guides";
  const [showReference, setShowReference] = useState(route.params.reference ?? false);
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
  const [unavailable, setUnavailable] = useState(false);

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={editor?.name ?? gt("App")}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt("Back to Apps")}
        actions={
          editor && mode && !isT3
            ? [
                {
                  accessibilityLabel: showReference
                    ? gt("Hide reference photo")
                    : gt("Show reference photo"),
                  icon: "photo",
                  selected: showReference,
                  onPress: () => setShowReference(!showReference),
                },
                {
                  accessibilityLabel: guides
                    ? gt("Hide composition guides")
                    : gt("Show composition guides"),
                  icon: "square.grid.2x2",
                  selected: guides,
                  disabled,
                  onPress: () => void change(editor.id, guides ? "standard" : "guides"),
                },
              ]
            : []
        }
      />
      <View className="flex-1" style={{ marginTop: top, marginBottom: insets.bottom }}>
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
              {gt("Could not load {name}. Check your connection and try again.", {
                name: editor.name,
              })}
            </AppText>
            <View>
              <Button label={gt("Try again")} onPress={() => setUnavailable(false)} />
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
                    accessibilityLabel={gt("Reference photo")}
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
                    label={photo ? gt("Replace") : gt("Choose photo")}
                    onPress={() => void pickPhoto()}
                  />
                  {photo ? (
                    <Button
                      size="compact"
                      tone="text"
                      label={gt("Remove")}
                      onPress={() => setPhoto(null)}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}
            {/* Third-party editors never receive the workspace bridge, chat context or sign-in headers. */}
            <WebView<object>
              key={editor.id}
              source={{ uri: editor.url }}
              // Pass every scheme to our origin check. WebView hands excluded ones to the OS.
              originWhitelist={["*"]}
              onShouldStartLoadWithRequest={(request) =>
                allowsAppViewNavigation(request.url, editor.url, request.isTopFrame)
              }
              onOpenWindow={() => undefined}
              sharedCookiesEnabled={false}
              thirdPartyCookiesEnabled={false}
              javaScriptCanOpenWindowsAutomatically={false}
              allowFileAccess={false}
              mixedContentMode="never"
              automaticallyAdjustContentInsets={false}
              startInLoadingState
              onError={() => setUnavailable(true)}
              onHttpError={(event) => {
                if (event.nativeEvent.url === editor.url) setUnavailable(true);
              }}
              onContentProcessDidTerminate={() => setUnavailable(true)}
              onRenderProcessGone={() => setUnavailable(true)}
            />
            {guides ? <CompositionGuides /> : null}
          </View>
        )}
      </View>
    </View>
  );
}
