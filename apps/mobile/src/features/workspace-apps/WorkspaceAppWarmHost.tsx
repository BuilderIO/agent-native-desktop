import { useEffect, useRef, useSyncExternalStore } from "react";
import { useWindowDimensions, View } from "react-native";
import { WebView } from "react-native-webview";

import { workspaceAppWarmPool as pool } from "./warmRuntime";

// A page keeps fetching for a moment after its load event.
const SETTLE_MS = 1500;
const GIVE_UP_MS = 20_000;
const PAGE_HEIGHT_FRACTION = 0.85;

/**
 * Hidden, off-screen pages that load the apps ahead of time. They share the web process pool and
 * cache with the app panel, so a later open starts from a warm page cache. Rendered at the app root.
 */
export function WorkspaceAppWarmHost() {
  const state = useSyncExternalStore(pool.subscribe, pool.getState);
  const { width, height } = useWindowDimensions();
  if (state.phase !== "running") return null;
  const urls = [
    ...state.live.map((slot) => slot.baseUrl),
    ...(state.walking ? [state.walking] : []),
  ];
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height: Math.round(height * PAGE_HEIGHT_FRACTION),
        // Off-screen but still in the window, so the page loads and paints at full size.
        transform: [{ translateX: -width * 2 }],
      }}
    >
      {urls.map((url) => (
        <WarmPage key={url} baseUrl={url} />
      ))}
    </View>
  );
}

function WarmPage(props: { readonly baseUrl: string }) {
  const { baseUrl } = props;
  const finished = useRef(false);
  const origin = new URL(baseUrl).origin;

  const finish = (ok: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (ok) pool.loaded(baseUrl);
    else pool.failed(baseUrl);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page that never reports back must not hold up the pages queued behind it
  useEffect(() => {
    const timer = setTimeout(() => finish(false), GIVE_UP_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- finish only touches a ref and the pool
  }, []);

  return (
    <WebView<object>
      source={{ uri: baseUrl }}
      // The subresources and caches settle shortly after the load event; wait before moving on.
      onLoadEnd={() => setTimeout(() => finish(true), SETTLE_MS)}
      onError={() => finish(false)}
      onHttpError={() => finish(false)}
      onContentProcessDidTerminate={() => finish(false)}
      // Only the app itself: no pop-ups, no sign-in hand-offs, no other sites.
      onShouldStartLoadWithRequest={(request) =>
        request.url === "about:blank" || request.url.startsWith(origin)
      }
      originWhitelist={["https://*", "http://*"]}
      setSupportMultipleWindows={false}
      sharedCookiesEnabled
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
    />
  );
}
