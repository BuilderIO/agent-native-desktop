import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { createWebViewEvaluator } from "../workspace-apps/webViewEvaluator";
import {
  NATIVE_BRIDGE_TEST_BASE_URL,
  NATIVE_BRIDGE_TEST_HTML,
  NATIVE_BRIDGE_TEST_URL,
} from "./devTestPage";
import { useNativeBridge } from "./useNativeBridge";

/** Development only: serves a local fixture page under a hosted app's origin so every call can be tried. */
export function NativeBridgeTestScreen() {
  const [evaluator] = useState(() => createWebViewEvaluator());
  const bridge = useNativeBridge(NATIVE_BRIDGE_TEST_BASE_URL, 0, evaluator, true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the isolated dev fixture owns the native splash instead of the normal app coordinator
  useEffect(() => {
    void SplashScreen.hideAsync();
    return () => evaluator.dispose();
  }, [evaluator]);
  return (
    <View style={{ flex: 1, backgroundColor: "#101516", paddingTop: 64, paddingBottom: 30 }}>
      <WebView
        {...bridge}
        source={{ html: NATIVE_BRIDGE_TEST_HTML, baseUrl: NATIVE_BRIDGE_TEST_URL }}
        originWhitelist={["https://labs.agent-native.com"]}
        style={{ flex: 1, backgroundColor: "#101516" }}
      />
    </View>
  );
}
