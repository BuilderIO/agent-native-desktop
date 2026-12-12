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
import { allowsAppViewNavigation } from "./appViewNavigation";
import { CompositionGuides } from "./CompositionGuides";
import { launcherEnabled } from "./launcherEnabled";
import { editors } from "./launcherEditors";
import { useLauncherEditors } from "./useLauncherEditors";

export function LauncherEditorScreen({ route }: StaticScreenProps<{ id: string }>) {
  const navigation = useNavigation();
  const gt = useGT();
  const top = useBarOverlap();
  const insets = useSafeAreaInsets();
  const { apps, change, failed, disabled } = useLauncherEditors();
  const editor = launcherEnabled
    ? editors.find((entry) => entry.id === route.params.id && entry.url)
    : undefined;
  const mode = editor && apps[editor.id];
  const guides = mode === "guides";
  const [unavailable, setUnavailable] = useState(false);

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={editor?.name ?? gt("App")}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt("Back to Apps")}
        actions={
          editor && mode
            ? [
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
            {/* Third-party editors never receive the workspace bridge, chat context or sign-in headers. */}
            <WebView<object>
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
