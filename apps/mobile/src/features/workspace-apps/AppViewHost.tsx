import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, View, type ViewInstance, useWindowDimensions } from "react-native";
import Animated, {
  FadeInDown,
  FadeOutDown,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  withSpring,
} from "react-native-reanimated";
import { WebView } from "react-native-webview";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { AppPoster, useAppSnapshot } from "./AppPoster";
import { NavigationLoadingStrip } from "./NavigationLoadingStrip";
import { PagerEdgeStrips, useHostedLayerStyle } from "./appPager";
import { LANDSCAPE_SPLIT_SPRING } from "./LandscapeSplitLayout";
import {
  registerAppViewControls,
  setAppBackgroundColor,
  useActiveAppBackgroundColor,
  useAppBackgroundColor,
  useAppSurface,
  useSurfaceFrame,
  type AppSurface,
  type SurfaceFrame,
} from "./appViewSurface";
import { isGoogleAuthStart, isGoogleConsent, signInWithGoogle } from "./googleSignIn";
import { lastAppUrlStore } from "./lastAppUrlStore";
import { logLaunch, logPageTimings } from "./launchTimings";
import { LocalBrowserScreen } from "../browser/local/LocalBrowserScreen";
import { connectedWorkspacesStore, DISPATCH_CATALOG_PATH } from "./connectedWorkspacesStore";
import { findCatalogApp, isLocalBrowserAppUrl, LOCAL_BROWSER_APP_URL } from "./mobileApps";
import type { PaneGuest } from "./paneRequest";
import { isSessionPromoteUrl, sessionPromoteUrl } from "./oauthCallback";
import { useNativeBridge } from "../native-bridge/useNativeBridge";
import { isLoaded, type HostedApp } from "./warmPool";
import {
  appViewPool as pool,
  installWorkspaceAppWarmUp,
  onWorkspaceAppAuthenticated,
  workspaceAppSnapshots,
} from "./warmRuntime";
import { buildDuoCornerInsetScript, deriveDuoCornerWidth } from "./duoCornerInset";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { useAppSnapshotCapture } from "./useAppSnapshotCapture";
import { createWebViewEvaluator } from "./webViewEvaluator";
import { useAppForeground } from "../../lib/appState";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import {
  allowsAppViewNavigation,
  decideAppViewRequest,
  isWorkspaceDocumentLoadEnd,
  isWorkspaceAppLink,
  WORKSPACE_APP_ORIGIN_WHITELIST,
} from "./appViewNavigation";
import { surfaceVisibilityScript } from "@agent-native/shell/surfaceVisibility";
import { T, useGT, Var } from "gt-react-native";

const LOAD_FAILED = "The app could not load. Check the connection and try again.";
const OTHER_SITE = "That link opens another site, which this panel does not open.";
const GOOGLE_NOT_FINISHED = "Google sign-in did not finish. Tap Back and try again.";
// A page keeps fetching for a moment after its load event.
const SETTLE_MS = 1500;
const GIVE_UP_MS = 20_000;
const PAGE_HEIGHT_FRACTION = 0.85;
const THEME_SETTLE_MS = 450;
const THEME_HYDRATE_MS = 1200;
const FIRST_PAINT_POLL_MS = 80;
const FIRST_PAINT_CAP_MS = 2400;
const CATALOG_REFRESH_MS = 5 * 60_000;
const SAFE_CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.,\s/]+\))$/i;
const SIGN_IN_PATH_PATTERN = /\/(sign-in|signin|login)(\/|\?|$)/i;
const lastCatalogSyncByOrigin = new Map<string, number>();

const CHECK_FIRST_PAINT_SCRIPT = `(function () {
  var body = document.body;
  if (!body || body.childElementCount === 0) return false;
  var text = (body.innerText || "").trim();
  if (text.length > 0) return true;
  return Boolean(
    document.querySelector(
      "main, [role='main'], article, nav, .ProseMirror, .mail-row-shell, [data-mail-thread-id], canvas, svg",
    ),
  );
})()`;

const WAIT_TWO_FRAMES_SCRIPT = `new Promise(function (resolve) {
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      resolve(true);
    });
  });
})`;

const READ_DISPATCH_CATALOG_SCRIPT = `fetch(${JSON.stringify(DISPATCH_CATALOG_PATH)}, { credentials: "same-origin", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : null), () => null)`;

function refreshWorkspaceCatalogFromWebView(
  origin: string,
  pageUrl: string,
  evaluate: (expression: string) => Promise<unknown>,
) {
  if (SIGN_IN_PATH_PATTERN.test(pageUrl)) return;
  const connected = connectedWorkspacesStore
    .getConnectedWorkspaces()
    .find((ws) => ws.origin === origin);
  const onlyDispatch =
    connected !== undefined &&
    connected.apps.length <= 1 &&
    connected.apps.every((app) => app.appId === "dispatch");
  const lastSync = lastCatalogSyncByOrigin.get(origin) ?? 0;
  if (!onlyDispatch && Date.now() - lastSync < CATALOG_REFRESH_MS) return;
  lastCatalogSyncByOrigin.set(origin, Date.now());
  void evaluate(READ_DISPATCH_CATALOG_SCRIPT)
    .then((payload) => {
      if (payload) {
        connectedWorkspacesStore.applyWorkspaceCatalog(origin, payload);
      } else if (onlyDispatch) {
        lastCatalogSyncByOrigin.delete(origin);
      }
    })
    .catch(() => {
      if (onlyDispatch) lastCatalogSyncByOrigin.delete(origin);
    });
}

function buildSyncThemeScript(appearance: "light" | "dark"): string {
  const isDark = appearance === "dark";
  const encodedTheme = JSON.stringify(appearance);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- injected WebView JS snippet, not user-facing copy
  return `(function () {
  try {
    var root = document.documentElement;
    if (!root) return false;
    var theme = ${encodedTheme};
    var isDark = ${isDark ? "true" : "false"};
    root.classList.toggle("dark", isDark);
    root.classList.toggle("light", !isDark);
    root.setAttribute("data-theme", theme);
    root.style.colorScheme = theme;
    var message = { type: "agent-native-theme-update", theme: theme, isDark: isDark };
    window.dispatchEvent(new CustomEvent("agent-native:theme-change", { detail: message }));
    return true;
  } catch (e) {
    return false;
  }
})()`;
}

function syncHostedPageTheme(
  evaluate: (expression: string) => Promise<unknown>,
  appearance: "light" | "dark",
) {
  void evaluate(buildSyncThemeScript(appearance)).catch(() => {});
}

function syncDuoCornerInset(
  evaluate: (expression: string) => Promise<unknown>,
  cornerWidth: number,
) {
  void evaluate(buildDuoCornerInsetScript(cornerWidth)).catch(() => {});
}

function sampleAppBackground(
  baseUrl: string,
  evaluate: (expression: string) => Promise<unknown>,
  appearance = "light",
) {
  void evaluate(SAMPLE_BACKGROUND_SCRIPT)
    .then((value) => {
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (SAFE_CSS_COLOR.test(trimmed)) setAppBackgroundColor(baseUrl, trimmed, appearance);
      }
    })
    .catch(() => {});
}

const SAMPLE_BACKGROUND_SCRIPT = `(async function () {
  // onLoadEnd and the app's first DOM paint may precede linked CSS/theme hydration.
  var stylesheets = Array.from(document.querySelectorAll('link[rel~="stylesheet"]'));
  var deadline = Date.now() + 4000;
  while (stylesheets.some(function (link) { return !link.disabled && !link.sheet; }) && Date.now() < deadline) {
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  await new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(resolve); }); });
  await new Promise(function (resolve) { setTimeout(resolve, 350); });
  var canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  var ctx = canvas.getContext("2d");
  if (!ctx) return null;
  var toOpaqueRgb = function (color) {
    if (!color || color === "transparent" || color === "none") return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0,0,0,0)";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    var d = ctx.getImageData(0, 0, 1, 1).data;
    if (d[3] < 215) return null;
    return "rgb(" + d[0] + ", " + d[1] + ", " + d[2] + ")";
  };
  var sampleAt = function (x, y) {
    if (!document.elementFromPoint) return null;
    var cur = document.elementFromPoint(x, y);
    while (cur && cur !== document.documentElement) {
      var rgb = toOpaqueRgb(getComputedStyle(cur).backgroundColor);
      if (rgb) return rgb;
      cur = cur.parentElement;
    }
    return null;
  };
  if (innerWidth > 0 && innerHeight > 0) {
    var samples = [
      sampleAt(Math.floor(innerWidth * 0.5), 4),
      sampleAt(Math.floor(innerWidth * 0.85), 4),
      sampleAt(Math.floor(innerWidth * 0.5), Math.max(4, innerHeight - 4)),
      sampleAt(Math.max(4, innerWidth - 4), Math.floor(innerHeight * 0.5)),
    ].filter(Boolean);
    if (samples.length > 0) {
      var counts = {};
      var best = samples[0];
      var bestCount = 0;
      for (var s = 0; s < samples.length; s++) {
        var c = samples[s];
        counts[c] = (counts[c] || 0) + 1;
        if (counts[c] > bestCount) {
          bestCount = counts[c];
          best = c;
        }
      }
      return best;
    }
  }
  if (document.body) {
    var bodyRgb = toOpaqueRgb(getComputedStyle(document.body).backgroundColor);
    if (bodyRgb) return bodyRgb;
  }
  if (document.documentElement) {
    var htmlRgb = toOpaqueRgb(getComputedStyle(document.documentElement).backgroundColor);
    if (htmlRgb) return htmlRgb;
  }
  return null;
})()`;

/**
 * The full-screen layer that keeps the apps' live web views mounted. The shown app is switched by
 * opacity, touches and stacking only, so opening an app that is already loaded is instant and it
 * keeps its exact state and scroll. Rendered once, at the app root.
 */
export function AppViewHost() {
  const state = useSyncExternalStore(pool.subscribe, pool.getState);
  const surface = useAppSurface();
  const frame = useSurfaceFrame();
  const { colorScheme } = useControlTheme();
  const activeBackground = useActiveAppBackgroundColor(colorScheme);
  const { height } = useWindowDimensions();
  const browserActive = isLocalBrowserAppUrl(surface?.baseUrl);
  const [browserMounted, setBrowserMounted] = useState(false);
  if (browserActive && !browserMounted) setBrowserMounted(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts idle warm-up when the shell can host pages
  useEffect(installWorkspaceAppWarmUp, []);
  // Before any screen has measured the app area, hidden pages get a typical one.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the pool which app is on screen, so it is never evicted
  useEffect(
    () => pool.setActive(browserActive ? null : (surface?.baseUrl ?? null)),
    [browserActive, surface?.baseUrl],
  );
  const layer = frame ?? { top: 100, bottom: Math.round(height * (1 - PAGE_HEIGHT_FRACTION)) };
  const bleedEdges =
    activeBackground !== null &&
    surface !== null &&
    !surface.split &&
    (surface.interactive || surface.drawerMode === true);
  const leftBleed = layer.left ?? 0;
  const rightBleed = layer.right ?? 0;
  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
    >
      {bleedEdges && layer.top > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: layer.top,
            backgroundColor: activeBackground,
          }}
        />
      ) : null}
      {bleedEdges && layer.bottom > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            height: layer.bottom,
            backgroundColor: activeBackground,
          }}
        />
      ) : null}
      {bleedEdges && leftBleed > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: leftBleed,
            backgroundColor: activeBackground,
          }}
        />
      ) : null}
      {bleedEdges && rightBleed > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            right: 0,
            width: rightBleed,
            backgroundColor: activeBackground,
          }}
        />
      ) : null}
      {state.apps.map((app) => (
        <HostedPage
          key={app.baseUrl}
          app={app}
          layer={layer}
          surface={surface?.baseUrl === app.baseUrl ? surface : null}
        />
      ))}
      {browserMounted ? (
        <NativeBrowserSurface layer={layer} surface={browserActive ? surface : null} />
      ) : null}
      {state.walking !== null ? <CachePage key={state.walking} baseUrl={state.walking} /> : null}
    </View>
  );
}

/** Keeps the native mobile browser mounted in the same companion layer as hosted workspace apps. */
function NativeBrowserSurface(props: {
  readonly layer: SurfaceFrame;
  readonly surface: AppSurface | null;
}) {
  const { surface } = props;
  const shown = surface !== null;
  const interactive = shown && surface.interactive;
  const stationary = surface?.split === true || surface?.drawerMode === true;
  const shotRef = useRef<ViewInstance>(null);
  const guestRef = useRef<PaneGuest>({ evaluate: async () => null });
  const snap = useAppSnapshotCapture(LOCAL_BROWSER_APP_URL, shotRef, shown);
  const { colorScheme } = useControlTheme();
  const style = useHostedLayerStyle(surface?.key ?? null, stationary);
  const isSplit = surface?.split === true;
  const targetLeft = props.layer.left ?? 0;
  const animatedLeft = useDerivedValue(() =>
    isSplit ? withSpring(targetLeft, LANDSCAPE_SPLIT_SPRING) : targetLeft,
  );
  const splitLeftStyle = useAnimatedStyle(() => ({
    left: animatedLeft.value,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the live browser guest so Agent Native chat can read page context and interact
  useEffect(() => {
    return registerAppViewControls(LOCAL_BROWSER_APP_URL, {
      leave: snap.leave,
      guest: { evaluate: (expression) => guestRef.current.evaluate(expression) },
    });
  }, [snap.leave]);

  return (
    <Animated.View
      pointerEvents={interactive ? "auto" : "none"}
      accessibilityElementsHidden={!interactive}
      importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
      className="absolute bg-screen"
      style={[
        {
          top: props.layer.top,
          bottom: props.layer.bottom,
          right: props.layer.right ?? 0,
          opacity: shown ? 1 : 0,
          zIndex: shown ? 10 : -1,
          elevation: shown ? 10 : 0,
        },
        splitLeftStyle,
        style,
      ]}
    >
      <View ref={shotRef} collapsable={false} className="flex-1">
        <LocalBrowserScreen
          embedded
          onPageColorChange={(color) =>
            setAppBackgroundColor(LOCAL_BROWSER_APP_URL, color, colorScheme)
          }
          onRegisterGuest={(guest) => {
            guestRef.current = guest;
          }}
        />
      </View>
      {shown && surface && !surface.drawerMode ? (
        <PagerEdgeStrips companionKey={surface.key} baseUrl={LOCAL_BROWSER_APP_URL} top={0} />
      ) : null}
    </Animated.View>
  );
}

function HostedPage(props: {
  readonly app: HostedApp;
  readonly layer: SurfaceFrame;
  readonly surface: AppSurface | null;
}) {
  const { app, surface } = props;
  const { baseUrl, loadId } = app;
  const origin = new URL(baseUrl).origin;
  const shown = surface !== null;
  const foreground = useAppForeground();
  const interactive = shown && surface.interactive;
  const [evaluator] = useState(() => createWebViewEvaluator());
  const nativeBridge = useNativeBridge(baseUrl, loadId, evaluator, interactive && foreground);
  // Tied to the load it came from, so asking for a new load clears it.
  const [failure, setFailure] = useState<{ readonly loadId: number; readonly text: string } | null>(
    null,
  );
  const notice = failure?.loadId === loadId ? failure.text : null;
  const setNotice = (text: string | null) => setFailure(text === null ? null : { loadId, text });
  const [navigationLoadId, setNavigationLoadId] = useState(0);
  const googleInFlight = useRef(false);
  const loggedLoad = useRef(0);
  const loggedStart = useRef(0);
  const currentUrl = useRef(app.url);
  const shotRef = useRef<ViewInstance>(null);
  const snap = useAppSnapshotCapture(baseUrl, shotRef, shown);
  const poster = useAppSnapshot(baseUrl);
  const { colorScheme } = useControlTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const nativeMetrics = useNativeLayoutMetrics();
  const deviceType = useDeviceType();
  const sampledBackground = useAppBackgroundColor(baseUrl, colorScheme);
  const loaded = isLoaded(app);
  const loading = app.failedId < loadId && (!loaded || navigationLoadId === loadId);
  const [paintedLoadId, setPaintedLoadId] = useState(0);
  const painted = paintedLoadId >= loadId;
  const stationary = surface?.split === true || surface?.drawerMode === true;
  const effectiveCornerWidth =
    surface !== null
      ? (surface.duoCornerWidth ?? 0)
      : deriveDuoCornerWidth({
          deviceType,
          nativeMetrics,
          width: windowWidth,
          height: windowHeight,
          split: windowWidth > windowHeight,
          supportsDuoEdgeToEdge: findCatalogApp(baseUrl)?.supportsDuoEdgeToEdge === true,
        });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for meaningful DOM content + two frames before fading out the poster so WebViews never flash white
  useEffect(() => {
    if (!loaded || painted) return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const markPainted = () => {
      if (cancelled) return;
      cancelled = true;
      if (pollTimer !== null) clearTimeout(pollTimer);
      setPaintedLoadId((prev) => Math.max(prev, loadId));
    };
    const capTimer = setTimeout(markPainted, FIRST_PAINT_CAP_MS);
    const probe = () => {
      if (cancelled) return;
      void evaluator
        .evaluate(CHECK_FIRST_PAINT_SCRIPT)
        .then((ready) => {
          if (cancelled) return;
          if (ready === true) {
            return evaluator
              .evaluate(WAIT_TWO_FRAMES_SCRIPT)
              .catch(() => true)
              .then(() => {
                sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
                markPainted();
              });
          }
          pollTimer = setTimeout(probe, FIRST_PAINT_POLL_MS);
          return undefined;
        })
        .catch(() => {
          if (!cancelled) pollTimer = setTimeout(probe, FIRST_PAINT_POLL_MS);
        });
    };
    probe();
    return () => {
      cancelled = true;
      clearTimeout(capTimer);
      if (pollTimer !== null) clearTimeout(pollTimer);
    };
  }, [loaded, painted, loadId, baseUrl, colorScheme, evaluator]);
  const style = useHostedLayerStyle(surface?.key ?? null, stationary);
  const isSplit = surface?.split === true;
  const targetLeft = props.layer.left ?? 0;
  const animatedLeft = useDerivedValue(() =>
    isSplit ? withSpring(targetLeft, LANDSCAPE_SPLIT_SPRING) : targetLeft,
  );
  const splitLeftStyle = useAnimatedStyle(() => ({
    left: animatedLeft.value,
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the Duo corner inset and syncs appearance when the hosted page is shown or orientation changes
  useEffect(() => {
    if (!loaded || !shown) return;
    syncDuoCornerInset(evaluator.evaluate, effectiveCornerWidth);
    syncHostedPageTheme(evaluator.evaluate, colorScheme);
    sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
    const settleTimer = setTimeout(() => {
      syncDuoCornerInset(evaluator.evaluate, effectiveCornerWidth);
      syncHostedPageTheme(evaluator.evaluate, colorScheme);
      sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
    }, THEME_SETTLE_MS);
    const hydrateTimer = setTimeout(() => {
      syncDuoCornerInset(evaluator.evaluate, effectiveCornerWidth);
      syncHostedPageTheme(evaluator.evaluate, colorScheme);
      sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
    }, THEME_HYDRATE_MS);
    return () => {
      clearTimeout(settleTimer);
      clearTimeout(hydrateTimer);
    };
  }, [loaded, shown, colorScheme, baseUrl, evaluator, effectiveCornerWidth]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes this mounted page to the pane host and to the screens that collapse it, and rejects pending reads when it unmounts
  useEffect(() => {
    const unregister = registerAppViewControls(baseUrl, {
      leave: snap.leave,
      guest: { evaluate: evaluator.evaluate },
    });
    return unregister;
  }, [baseUrl, evaluator, snap.leave]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only closing the page rejects pending reads; resizing its controls keeps them alive
  useEffect(() => () => evaluator.dispose(), [evaluator]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page that never reports back must not hold up the pages queued behind it
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => pool.failed(baseUrl, loadId), GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [baseUrl, loadId, loaded]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- logs the moment an app comes on screen, for the development timings
  useEffect(() => {
    if (shown) logLaunch(baseUrl, "shown", { loaded, poster: poster !== null });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- only the moment it comes on screen matters
  }, [shown, baseUrl]);

  const startGoogleSignIn = (startUrl: string) => {
    if (googleInFlight.current) return;
    googleInFlight.current = true;
    setNotice(null);
    signInWithGoogle(startUrl)
      .then((token) => {
        if (token === null) setNotice(GOOGLE_NOT_FINISHED);
        else {
          workspaceAppSnapshots.invalidate();
          pool.reload(baseUrl, sessionPromoteUrl(baseUrl, token));
        }
      })
      .catch(() => setNotice(GOOGLE_NOT_FINISHED))
      .finally(() => {
        googleInFlight.current = false;
      });
  };

  const openExternalLink = (url: string) => {
    void tryOpenExternalUrl(url, "workspace-app");
  };

  const icon = findCatalogApp(baseUrl)?.icon;
  return (
    <Animated.View
      // Mounted for good: a hidden page stays in the window at full size, only invisible.
      pointerEvents={interactive ? "auto" : "none"}
      accessibilityElementsHidden={!interactive}
      importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
      className="absolute bg-sheet-solid"
      style={[
        {
          top: props.layer.top,
          bottom: props.layer.bottom,
          right: props.layer.right ?? 0,
          // Keep hidden preloaded WebViews at full opacity off-screen (via useHostedLayerStyle)
          // so iOS WKWebView does not throttle rAF/paint before the user flips to them.
          opacity: 1,
          zIndex: shown ? 10 : -1,
          elevation: shown ? 10 : 0,
          ...(sampledBackground ? { backgroundColor: sampledBackground } : {}),
        },
        splitLeftStyle,
        style,
      ]}
    >
      <View ref={shotRef} collapsable={false} className="flex-1">
        <WebView<object>
          key={loadId}
          {...nativeBridge}
          containerStyle={{ flex: 1, backgroundColor: sampledBackground ?? "transparent" }}
          source={{ uri: app.url }}
          injectedJavaScriptBeforeContentLoaded={
            (nativeBridge.injectedJavaScriptBeforeContentLoaded ?? "") +
            buildDuoCornerInsetScript(effectiveCornerWidth)
          }
          onNavigationStateChange={(navState) => {
            if (typeof navState.url === "string" && navState.url.length > 0) {
              currentUrl.current = navState.url;
              lastAppUrlStore.record(baseUrl, navState.url);
            }
          }}
          onLoadStart={(event) => {
            nativeBridge.onLoadStart(event);
            // Android reports history-only changes as starts with loading already false.
            if (Platform.OS === "ios" || event.nativeEvent.loading) {
              setNavigationLoadId((current) => Math.max(current, loadId));
            }
            if (typeof event.nativeEvent.url === "string" && event.nativeEvent.url.length > 0) {
              currentUrl.current = event.nativeEvent.url;
            }
            if (loggedStart.current !== loadId) {
              loggedStart.current = loadId;
              logLaunch(baseUrl, "load-start", { shown });
            }
          }}
          onLoadEnd={(event) => {
            nativeBridge.onLoadEnd();
            if (isWorkspaceDocumentLoadEnd(event.nativeEvent, Platform.OS === "ios")) {
              setNavigationLoadId((current) => (current === loadId ? 0 : current));
            }
            if (notice === OTHER_SITE) setNotice(null);
            // The session endpoint has set the cookie: forget the token and open the app itself.
            if (isSessionPromoteUrl(app.url)) {
              pool.reload(baseUrl, baseUrl);
              return;
            }
            if (typeof event.nativeEvent.url === "string" && event.nativeEvent.url.length > 0) {
              currentUrl.current = event.nativeEvent.url;
              lastAppUrlStore.record(baseUrl, event.nativeEvent.url);
            }
            pool.loaded(baseUrl, loadId);
            snap.pageLoaded(event.nativeEvent.url);
            if (
              typeof event.nativeEvent.url === "string" &&
              event.nativeEvent.url.length > 0 &&
              !SIGN_IN_PATH_PATTERN.test(event.nativeEvent.url) &&
              !isSessionPromoteUrl(event.nativeEvent.url)
            ) {
              onWorkspaceAppAuthenticated();
            }
            syncDuoCornerInset(evaluator.evaluate, effectiveCornerWidth);
            syncHostedPageTheme(evaluator.evaluate, colorScheme);
            sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
            refreshWorkspaceCatalogFromWebView(origin, event.nativeEvent.url, evaluator.evaluate);
            setTimeout(() => {
              syncDuoCornerInset(evaluator.evaluate, effectiveCornerWidth);
              syncHostedPageTheme(evaluator.evaluate, colorScheme);
              sampleAppBackground(baseUrl, evaluator.evaluate, colorScheme);
            }, THEME_SETTLE_MS);
            if (loggedLoad.current !== loadId) {
              loggedLoad.current = loadId;
              logLaunch(baseUrl, "loaded", { shown, poster: poster !== null });
              logPageTimings(baseUrl, evaluator.evaluate);
            }
          }}
          // WKWebView blanks a page whose process was killed or whose load failed; load it again.
          onContentProcessDidTerminate={() => pool.reload(baseUrl, app.url)}
          onError={() => {
            if (isLoaded(app)) return;
            pool.failed(baseUrl, loadId);
            setNotice(LOAD_FAILED);
          }}
          onHttpError={(event) => {
            const url = event.nativeEvent.url;
            if (isLoaded(app) || !url || url !== currentUrl.current) return;
            pool.failed(baseUrl, loadId);
            setNotice(LOAD_FAILED);
          }}
          onShouldStartLoadWithRequest={(request) => {
            // Google refuses sign-in inside an embedded page: run it in the system browser instead.
            if (isGoogleAuthStart(request.url, origin) || isGoogleConsent(request.url)) {
              if (interactive && foreground) startGoogleSignIn(request.url);
              return false;
            }
            const decision = decideAppViewRequest({
              url: request.url,
              baseUrl,
              isTopFrame: request.isTopFrame,
              navigationType: request.navigationType,
              canOpenExternal: interactive && foreground,
            });
            if (decision === "allow") return true;
            if (decision === "open-external") openExternalLink(request.url);
            else if (decision === "notice") setNotice(OTHER_SITE);
            return false;
          }}
          onOpenWindow={
            Platform.OS === "ios"
              ? ({ nativeEvent: { targetUrl } }) => {
                  if (!interactive || !foreground || !isWorkspaceAppLink(targetUrl)) return;
                  if (isGoogleAuthStart(targetUrl, origin) || isGoogleConsent(targetUrl)) {
                    startGoogleSignIn(targetUrl);
                  } else if (allowsAppViewNavigation(targetUrl, baseUrl)) {
                    void evaluator
                      .evaluate(`location.assign(${JSON.stringify(targetUrl)})`)
                      .catch(() => setNotice(LOAD_FAILED));
                  } else {
                    openExternalLink(targetUrl);
                  }
                }
              : undefined
          }
          originWhitelist={WORKSPACE_APP_ORIGIN_WHITELIST}
          setSupportMultipleWindows={false}
          sharedCookiesEnabled
          style={{ flex: 1, backgroundColor: "transparent" }}
        />
      </View>
      {shown ? <NavigationLoadingStrip loading={loading} /> : null}
      {notice === null ? (
        <AppPoster
          key={loadId}
          uri={poster?.uri ?? null}
          icon={icon}
          ready={loaded && painted}
          backgroundColor={sampledBackground}
        />
      ) : null}
      {shown && notice !== null ? (
        <View className="absolute inset-x-0 bottom-0 gap-2 border-t border-border bg-sheet-solid p-3">
          <Text className="text-xs text-foreground">{notice}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setNotice(null);
              pool.reload(baseUrl, app.url);
            }}
            className="h-9 items-center justify-center self-start rounded-full bg-subtle px-4"
          >
            <Text className="text-xs font-t3-bold text-foreground">
              <T>
                Back to <Var>{surface.name}</Var>
              </T>
            </Text>
          </Pressable>
        </View>
      ) : null}
      {shown && !surface.split ? (
        <SurfaceOverlays surface={surface} hasNotice={notice !== null} />
      ) : null}
    </Animated.View>
  );
}

function SurfaceOverlays(props: { readonly surface: AppSurface; readonly hasNotice: boolean }) {
  const gt = useGT();
  const { surface } = props;
  const [dismissedReply, setDismissedReply] = useState<string | null>(null);
  const showReply =
    surface.latestReply !== null && !props.hasNotice && surface.latestReply !== dismissedReply;

  return (
    <>
      {showReply ? (
        <Animated.View
          entering={FadeInDown.duration(180).reduceMotion(ReduceMotion.System)}
          exiting={FadeOutDown.duration(140).reduceMotion(ReduceMotion.System)}
          className="absolute inset-x-3 bottom-3 z-20"
        >
          <GlassSurface
            chrome="none"
            className="border border-composer-border"
            glassEffectStyle="regular"
            tintColor="transparent"
            fallbackClassName="border border-composer-border bg-composer-surface"
            style={{
              borderRadius: 20,
              borderCurve: "continuous",
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              paddingLeft: 12,
              paddingRight: 8,
              paddingVertical: 9,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Open latest reply in chat")}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                surface.onChat();
              }}
              className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
            >
              <View className="size-7 items-center justify-center rounded-full bg-primary/15">
                <SymbolView
                  name="bubble.left"
                  size={13}
                  tintColorClassName="accent-primary"
                  type="monochrome"
                />
              </View>
              <Text
                className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                numberOfLines={2}
              >
                {surface.latestReply}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Dismiss reply preview")}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                setDismissedReply(surface.latestReply);
              }}
              className="size-7 items-center justify-center rounded-full bg-subtle/80 active:opacity-70"
            >
              <SymbolView
                name="xmark"
                size={11}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          </GlassSurface>
        </Animated.View>
      ) : null}
      {!surface.drawerMode ? (
        <PagerEdgeStrips companionKey={surface.key} baseUrl={surface.baseUrl} top={0} />
      ) : null}
    </>
  );
}

/**
 * One page, cycling through the apps that do not fit in the kept set, only to fill the web cache.
 * Never shown, and it has no bridge: it loads the app's address and moves on.
 */
function CachePage(props: { readonly baseUrl: string }) {
  const { baseUrl } = props;
  const { width, height } = useWindowDimensions();
  const finished = useRef(false);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    pool.walked(baseUrl);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page that never reports back must not hold up the pages queued behind it
  useEffect(() => {
    const timer = setTimeout(finish, GIVE_UP_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- finish only touches a ref and the pool
  }, []);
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
      <WebView<object>
        source={{ uri: baseUrl }}
        injectedJavaScriptBeforeContentLoaded={surfaceVisibilityScript(true)}
        injectedJavaScript={surfaceVisibilityScript(true) + ";true;"}
        // The subresources and caches settle shortly after the load event; wait before moving on.
        onLoadEnd={() => setTimeout(finish, SETTLE_MS)}
        onError={finish}
        onHttpError={finish}
        onContentProcessDidTerminate={finish}
        onShouldStartLoadWithRequest={(request) =>
          allowsAppViewNavigation(request.url, baseUrl, request.isTopFrame)
        }
        originWhitelist={WORKSPACE_APP_ORIGIN_WHITELIST}
        setSupportMultipleWindows={false}
        sharedCookiesEnabled
        style={{ flex: 1 }}
      />
    </View>
  );
}
