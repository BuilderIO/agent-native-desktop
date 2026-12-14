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

export async function captureVisibleApp(isVisibleThread: () => boolean) {
  if (!isVisibleThread()) return {};
  const target = visibleTarget();
  if (!target || target.kind === "unsupported") return {};
  const result = await captureAppTarget(target);
  if (!result.ok || !isVisibleThread() || visibleTarget() !== target) return {};
  const { dataUrl, width, height } = result.screen;
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) return {};
  return { data: dataUrl.slice(prefix.length), width, height };
}
