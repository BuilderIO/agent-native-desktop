import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { setAppBackgroundColor, useAppBackgroundColor } from "./appViewSurface";
import type { WebViewEvaluator } from "./webViewEvaluator";

const FIRST_PAINT_POLL_MS = 80;
const FIRST_PAINT_CAP_MS = 2400;
const REVEAL_MS = 180;
const SAFE_CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.,\s/]+\))$/i;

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

const SAMPLE_BACKGROUND_SCRIPT = `(async function () {
  // onLoadEnd and the app's first DOM paint may precede linked CSS/theme hydration.
  var stylesheets = Array.from(document.querySelectorAll('link[rel~="stylesheet"]'));
  var deadline = Date.now() + 4000;
  while (stylesheets.some(function (link) { return !link.disabled && !link.sheet; }) && Date.now() < deadline) {
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  // WKWebView can throttle animation frames while the native host is transparent.
  await new Promise(function (resolve) {
    var timeout = setTimeout(resolve, 120);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { clearTimeout(timeout); resolve(); });
    });
  });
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

// Public sites get no workspace bridge. Reuse the edge sampler and report only
// the chrome color, including when a site switches theme without navigating.
export const EDITOR_BACKGROUND_SCRIPT = `(function () {
  var timer;
  var sample = async function () {
    var color = await ${SAMPLE_BACKGROUND_SCRIPT};
    if (color) window.ReactNativeWebView.postMessage(color);
  };
  var schedule = function () {
    clearTimeout(timer);
    timer = setTimeout(sample, 80);
  };
  var observer = new MutationObserver(schedule);
  var options = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode"] };
  observer.observe(document.documentElement, options);
  if (document.body) observer.observe(document.body, options);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", schedule);
  sample();
})();true;`;

export async function readAppBackground(evaluate: WebViewEvaluator["evaluate"]) {
  const value = await evaluate(SAMPLE_BACKGROUND_SCRIPT);
  const color = typeof value === "string" ? value.trim() : "";
  return SAFE_CSS_COLOR.test(color) ? color : null;
}

export function useAppPageReveal({
  baseUrl,
  loadId,
  loaded,
  shown,
  appearance,
  evaluate,
}: {
  readonly baseUrl: string;
  readonly loadId: number;
  readonly loaded: boolean;
  readonly shown: boolean;
  readonly appearance: "light" | "dark";
  readonly evaluate: WebViewEvaluator["evaluate"];
}) {
  const [readyLoadId, setReadyLoadId] = useState(0);
  const ready = readyLoadId === loadId;
  const backgroundColor = useAppBackgroundColor(baseUrl, appearance);
  const wasWaitingOnScreen = useRef(false);
  const opacity = useSharedValue(shown && !ready ? 0 : 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the bounded paint and color probe when WebKit finishes loading this document
  useEffect(() => {
    if (!loaded || ready) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const finish = (backgroundColor: string | null) => {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(deadline);
      clearTimeout(retry);
      if (backgroundColor !== null) setAppBackgroundColor(baseUrl, backgroundColor, appearance);
      setReadyLoadId(loadId);
    };
    const deadline = setTimeout(() => finish(null), FIRST_PAINT_CAP_MS);
    const probe = async () => {
      const color = await evaluate(CHECK_FIRST_PAINT_SCRIPT)
        .then((painted) => {
          if (painted !== true || cancelled) return null;
          return readAppBackground(evaluate);
        })
        // Navigations and suspended WebViews can interrupt a probe; retry until the deadline.
        .catch(() => null);
      if (color !== null) {
        finish(color);
        return;
      }
      if (!cancelled) retry = setTimeout(() => void probe(), FIRST_PAINT_POLL_MS);
    };
    void probe();
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      clearTimeout(retry);
    };
  }, [appearance, baseUrl, evaluate, loadId, loaded, ready]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the warm pool painting off-screen and fades only pages that became ready on-screen
  useLayoutEffect(() => {
    const waitingOnScreen = shown && !ready;
    if (waitingOnScreen) {
      opacity.set(0);
    } else if (shown && wasWaitingOnScreen.current) {
      opacity.set(
        withTiming(1, {
          duration: REVEAL_MS,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        }),
      );
    } else {
      opacity.set(1);
    }
    wasWaitingOnScreen.current = waitingOnScreen;
  }, [opacity, ready, shown]);

  const fadeStyle = useAnimatedStyle(() => ({ opacity: shown && !ready ? 0 : opacity.get() }));
  return { ready, backgroundColor, fadeStyle };
}
