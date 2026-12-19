import { currentAppCaptureTarget } from "@agent-native/shell";
import type { EditorApplySourceRequest, ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { readThreadShell } from "~/state/entities";
import { buildSourceEdits } from "../launcher/applySourceDraft";
import {
  liveTab,
  tabGeneration,
  visibleChatEditor,
  visibleSourceWorkspace,
  waitForModLoaded,
} from "../launcher/library";
import {
  latestSourceTurn,
  preparedSourceCheckout,
  settledSourceTurns,
  sourceBaseline,
} from "../launcher/sourceTurn";
import { captureVisibleApp } from "./captureVisibleApp";

export async function applyVisibleSource(
  ref: ScopedThreadRef,
  { appId, projectId, runId, messageId }: EditorApplySourceRequest,
  visible: () => boolean,
) {
  const stale = { applied: false, reason: "stale" };
  const key = scopedThreadKey(ref);
  const layout = () => useLauncherThreads.getState().get(key);
  const strip = layout();
  const generation = tabGeneration(appId);
  const target = () => currentAppCaptureTarget("editor:" + appId);
  const original = target();
  const checkout = () => visibleSourceWorkspace() ?? preparedSourceCheckout(appId, ref.threadId);
  const workspace = checkout();
  if (!workspace || !original || original.appId !== appId || !liveTab(appId)) return stale;
  const baseline = sourceBaseline(messageId, appId, workspace);
  if (
    !baseline ||
    baseline.listingRequested ||
    (baseline.document && baseline.document.deref() !== original)
  )
    return stale;
  const turn = () => latestSourceTurn(appId, workspace, ref.threadId);
  const current = () => {
    const chat = readThreadShell(ref);
    return (
      visible() &&
      chat?.projectId === projectId &&
      chat.runtime?.activeRunId === runId &&
      chat.interactionMode === "default" &&
      (chat.runtimeMode === "auto" || chat.runtimeMode === "full-access") &&
      layout() === strip &&
      tabGeneration(appId) === generation &&
      visibleChatEditor() === appId &&
      checkout() === workspace &&
      turn()?.messageId === messageId
    );
  };
  const beforeBuild = () => current() && target() === original;
  if (!beforeBuild()) return stale;
  await settledSourceTurns(appId, workspace, ref.threadId);
  if (!beforeBuild()) return stale;
  if (turn()?.digest !== "") return { applied: false, reason: "baseline" };
  const built = await buildSourceEdits(appId, workspace, undefined, messageId, beforeBuild);
  if (!built.applied) return built;
  if (built.owner !== messageId) return { applied: false, reason: "clean" };

  // A successful build can outlive its pane. Only the new document that painted this
  // change may supply proof, even if another document has the same editor id.
  const saved = { applied: true, loaded: false };
  if (!beforeBuild() || !(await waitForModLoaded(built.changeId, 15_000))) return saved;
  const painted = target();
  const tab = liveTab(appId);
  if (
    !painted ||
    painted === original ||
    painted.appId !== appId ||
    !tab ||
    (painted.url && painted.url !== tab.url) ||
    tab.pendingMods?.size ||
    tab.loadingMods?.size
  )
    return saved;
  const sameDocument = () => current() && target() === painted && liveTab(appId) === tab;
  if (!sameDocument()) return saved;
  const screenshot = await captureVisibleApp(sameDocument).catch(() => ({}));
  return sameDocument() ? { applied: true, loaded: true, screenshot } : saved;
}
