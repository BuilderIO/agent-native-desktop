import { currentAppCaptureTarget } from "@agent-native/shell";
import type { EditorApplySourceRequest } from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { readThreadShell } from "~/state/entities";
import { buildSourceEdits } from "../launcher/applySourceDraft";
import {
  framePainted,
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
  isCurrentRequest: (owner: string) => boolean,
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
  // A steer can arrive while setup is still recording the original message's baseline.
  // The latest request must still own the run, even when its checkout was prepared earlier.
  const turn = () => latestSourceTurn(appId, workspace, ref.threadId);
  const owner = turn()?.messageId;
  if (!owner || (owner !== messageId && sourceBaseline(messageId, appId, workspace))) return stale;
  const baseline = sourceBaseline(owner, appId, workspace);
  if (
    !baseline ||
    baseline.listingRequested ||
    (baseline.document && baseline.document.deref() !== original)
  )
    return stale;
  const current = () => {
    const chat = readThreadShell(ref);
    return (
      isCurrentRequest(owner) &&
      chat?.projectId === projectId &&
      chat.runtime?.activeRunId === runId &&
      !chat.source?.latestRunStopRequested &&
      chat.interactionMode === "default" &&
      (chat.runtimeMode === "auto" || chat.runtimeMode === "full-access") &&
      layout() === strip &&
      tabGeneration(appId) === generation &&
      visibleChatEditor() === appId &&
      checkout() === workspace &&
      turn()?.messageId === owner
    );
  };
  const beforeBuild = () => current() && target() === original;
  if (!beforeBuild()) return stale;
  await settledSourceTurns(appId, workspace, ref.threadId);
  if (!beforeBuild()) return stale;
  // A resumed save must match both the prepared patch and Desktop's receipt under the
  // checkout lock. Never treat an interrupted draft as a clean starting point for edits.
  const digest = turn()?.digest;
  const resume =
    appId !== "t3" &&
    !!digest &&
    baseline.interruptedSave === true &&
    baseline.thread === ref.threadId &&
    baseline.digest === digest;
  if (digest !== "" && !resume) return { applied: false, reason: "baseline" };
  const built = await buildSourceEdits(
    appId,
    workspace,
    digest || undefined,
    owner,
    appId === "t3" ? undefined : { thread: key, ...(resume && { resume: true }) },
    beforeBuild,
  );
  // The ordinary build failure instructions allow rewriting and retrying. A recovery
  // attempt never authorizes either operation on top of an existing draft.
  if (!built.applied) return resume ? { applied: false, reason: "baseline" } : built;
  if (built.owner !== owner) return { applied: false, reason: "clean" };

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
  // A silent packaged frame can clear its loading indicator without ever showing content.
  // Native views and local servers use their own activation checks.
  const packagedFrame =
    painted.kind === "editor-frame" && URL.parse(tab.url)?.hostname === `${appId}.artcraft.invalid`;
  const sameDocument = () =>
    current() &&
    target() === painted &&
    liveTab(appId) === tab &&
    (!packagedFrame || framePainted(appId, tab.url));
  if (!sameDocument()) return saved;
  const screenshot = await captureVisibleApp(sameDocument).catch(() => ({}));
  return sameDocument() ? { applied: true, loaded: true, screenshot } : saved;
}
