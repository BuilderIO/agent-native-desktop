import {
  currentAppCaptureTarget,
  effectiveWorkspaceAppMode,
  selectedWorkspaceAppKey,
} from "@agent-native/shell";
import { captureAppTarget } from "../launcher/appCapture";
import { visibleChatEditor } from "../launcher/library";

// The caller supplies no coordinates or app id. Resolve the pane entirely in the
// renderer, then re-check ownership after the asynchronous Electron round trip.
function visibleTarget() {
  if (document.visibilityState !== "visible") return null;
  const editor = visibleChatEditor();
  const key = editor
    ? "editor:" + editor
    : effectiveWorkspaceAppMode() === "panel"
      ? selectedWorkspaceAppKey()
      : null;
  return key ? currentAppCaptureTarget(key) : null;
}

// An editor reload (a finished source edit, a Vite rebuild) re-registers the
// pane's capture target while pixels are in flight, so that reply is dropped as
// stale. Retry against the new target, which re-runs every guard from scratch,
// but only for the same app: a switch to another app must never return its pixels.
const attempts = 3;

// `expected` binds the pixels to the app a build saved: a switch to another app or checkout before
// or during capture returns nothing instead of that other app's screen.
export async function captureVisibleApp(
  isVisibleThread: () => boolean,
  expected?: { app: string; owns: () => boolean },
) {
  const bound = () => !expected || (visibleChatEditor() === expected.app && expected.owns());
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (!isVisibleThread() || !bound()) return {};
    const target = visibleTarget();
    if (!target || target.kind === "unsupported") return {};
    if (expected && target.appId !== expected.app) return {};
    const result = await captureAppTarget(target);
    if (!isVisibleThread() || !bound()) return {};
    const current = visibleTarget();
    if (current !== target) {
      if (current?.key === target.key && current.appId === target.appId) continue;
      return {};
    }
    if (!result.ok) return {};
    const { dataUrl, width, height } = result.screen;
    const prefix = "data:image/png;base64,";
    if (!dataUrl.startsWith(prefix)) return {};
    return { data: dataUrl.slice(prefix.length), width, height };
  }
  return {};
}
