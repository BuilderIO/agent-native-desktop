import { nativeBridgeGuestScript } from "@agent-native/shell/nativeBridge";
import { surfaceVisibilityScript } from "@agent-native/shell/surfaceVisibility";
import { randomUUID } from "expo-crypto";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { AppState } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";

import { WORKSPACE_APP_GUEST_SCRIPT } from "../workspace-apps/guestScript";
import type { WebViewEvaluator } from "../workspace-apps/webViewEvaluator";
import { createMobileBridgeAdapter } from "./adapter";
import { subscribeNativeNetwork } from "./deviceNetwork";
import { startBridgeEvents } from "./events";
import { createNativeBridge, isHostedAppUrl } from "./protocol";

function createWebViewBridge(baseUrl: string, loadId: number, evaluator: WebViewEvaluator) {
  let node: WebView<object> | null = null;
  let currentUrl = "";
  const adapter = createMobileBridgeAdapter(baseUrl);
  const session = `${loadId}.${randomUUID()}`;
  const bridge = createNativeBridge({
    baseUrl,
    session,
    adapter,
    send: (message) => {
      if (!isHostedAppUrl(currentUrl, baseUrl)) return;
      node?.injectJavaScript(
        `if(location.href===${JSON.stringify(currentUrl)})window.__anNativeReceive?.(${JSON.stringify(message)});true;`,
      );
    },
  });
  let shown = false;
  const applyVisibility = () => {
    if (isHostedAppUrl(currentUrl, baseUrl))
      node?.injectJavaScript(surfaceVisibilityScript(!shown) + ";true;");
  };
  return {
    setVisible(next: boolean) {
      shown = next;
      applyVisibility();
    },
    start() {
      const stop = startBridgeEvents(bridge, {
        onAppState: (listener) => {
          const subscription = AppState.addEventListener("change", listener);
          return () => subscription.remove();
        },
        onNetwork: subscribeNativeNetwork,
      });
      return () => {
        stop();
        bridge.dispose();
        adapter.reset();
      };
    },
    props: {
      ref: (next: WebView<object> | null) => {
        node = next;
        evaluator.attach(next ? (script) => next.injectJavaScript(script) : null);
      },
      injectedJavaScriptBeforeContentLoaded:
        WORKSPACE_APP_GUEST_SCRIPT + nativeBridgeGuestScript(session),
      injectedJavaScriptBeforeContentLoadedForMainFrameOnly: true,
      onLoadStart: (event: { nativeEvent: { url: string } }) => {
        currentUrl = event.nativeEvent.url;
        bridge.reset();
        adapter.reset();
      },
      onNavigationStateChange: (navigation: { url: string }) => {
        currentUrl = navigation.url;
        applyVisibility();
      },
      onLoadEnd: applyVisibility,
      onMessage: (event: WebViewMessageEvent) => {
        if (evaluator.handleMessage(event.nativeEvent.data)) return;
        if (event.nativeEvent.url !== currentUrl) return;
        void bridge.handleMessage(event.nativeEvent.data, event.nativeEvent.url);
      },
    },
  };
}

export function useNativeBridge(
  baseUrl: string,
  loadId: number,
  evaluator: WebViewEvaluator,
  visible: boolean,
) {
  const controller = useMemo(
    () => createWebViewBridge(baseUrl, loadId, evaluator),
    [baseUrl, loadId, evaluator],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- WebKit keeps cached pages visible to document APIs; pause their reads when the host hides them
  useLayoutEffect(() => controller.setVisible(visible), [controller, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the WebView bridge to native lifecycle and releases document listeners
  useEffect(() => controller.start(), [controller]);
  return {
    ...controller.props,
    injectedJavaScriptBeforeContentLoaded:
      surfaceVisibilityScript(!visible) + controller.props.injectedJavaScriptBeforeContentLoaded,
    injectedJavaScript: surfaceVisibilityScript(!visible) + ";true;",
  };
}
