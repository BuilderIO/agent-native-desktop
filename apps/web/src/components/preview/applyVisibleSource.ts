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
  clearBackgroundSourceThread,
  isBackgroundSourceTurn,
  latestSourceTurn,
  preparedSourceCheckout,
  recordTurnSaveReceipt,
  settledSourceTurns,
  sourceBaseline,
} from "../launcher/sourceTurn";
import { captureVisibleApp } from "./captureVisibleApp";

export async function applyVisibleSource(
  ref: ScopedThreadRef,
  { appId, projectId, runId, messageId }: EditorApplySourceRequest,
  isCurrentRequest: (owner: string) => boolean,
) {
  const key = scopedThreadKey(ref);
  const background = isBackgroundSourceTurn(ref, appId, messageId);
  const layout = () => useLauncherThreads.getState().get(key);
  const strip = background ? undefined : layout();
  const generation = background ? 0 : tabGeneration(appId);
  const target = () => currentAppCaptureTarget("editor:" + appId);
  const original = background ? null : target();
  const checkout = () =>
    background
      ? preparedSourceCheckout(appId, ref.threadId)
      : (visibleSourceWorkspace() ?? preparedSourceCheckout(appId, ref.threadId));
  const workspace = checkout();
  const fail = (
    owner: string | undefined,
    reason: "stale" | "baseline" | "clean" | "changed" | "rejected" | "failed",
    detail?: string,
  ) => {
    if (reason === "rejected") recordTurnSaveReceipt(owner, { status: "rejected" });
    else recordTurnSaveReceipt(owner, { status: "refused", reason, ...(detail ? { detail } : {}) });
    return detail ? { applied: false, reason, detail } : { applied: false, reason };
  };
  if (!workspace || (!background && (!original || original.appId !== appId || !liveTab(appId)))) {
    return fail(messageId, "stale");
  }
  // A steer can arrive while setup is still recording the original message's baseline.
  // The latest request must still own the run, even when its checkout was prepared earlier.
  const turn = () => latestSourceTurn(appId, workspace, ref.threadId);
  const owner = turn()?.messageId;
  if (!owner || (owner !== messageId && sourceBaseline(messageId, appId, workspace))) {
    return fail(owner ?? messageId, "stale");
  }
  const baseline = sourceBaseline(owner, appId, workspace);
  if (
    !baseline ||
    baseline.listingRequested ||
    (!background && baseline.document && baseline.document.deref() !== original)
  ) {
    return fail(owner, "stale");
  }
  const current = () => {
    const chat = readThreadShell(ref);
    return (
      isCurrentRequest(owner) &&
      chat?.projectId === projectId &&
      chat.runtime?.activeRunId === runId &&
      !chat.source?.latestRunStopRequested &&
      chat.interactionMode === "default" &&
      (chat.runtimeMode === "auto" || chat.runtimeMode === "full-access") &&
      (background ||
        (layout() === strip &&
          tabGeneration(appId) === generation &&
          visibleChatEditor() === appId)) &&
      checkout() === workspace &&
      turn()?.messageId === owner
    );
  };
  const beforeBuild = () => current() && (background || target() === original);
  if (!beforeBuild()) return fail(owner, "stale");
  await settledSourceTurns(appId, workspace, ref.threadId);
  if (!beforeBuild()) return fail(owner, "stale");
  // A resumed save must match both the prepared patch and Desktop's receipt under the
  // checkout lock. Never treat an interrupted draft as a clean starting point for edits.
  const digest = turn()?.digest;
  const resume =
    appId !== "t3" &&
    !!digest &&
    baseline.interruptedSave === true &&
    baseline.thread === ref.threadId &&
    baseline.digest === digest;
  if (digest !== "" && !resume) return fail(owner, "baseline");
  const built = await buildSourceEdits(
    appId,
    workspace,
    digest || undefined,
    owner,
    appId === "t3" ? undefined : { thread: key, ...(resume && { resume: true }) },
    beforeBuild,
    background,
  );
  if (background) clearBackgroundSourceThread(key, owner);
  // The ordinary build failure instructions allow rewriting and retrying. A recovery
  // attempt never authorizes either operation on top of an existing draft.
  if (!built.applied) {
    if (resume) return fail(owner, "baseline");
    return fail(owner, built.reason, built.reason === "failed" ? built.detail : undefined);
  }
  if (built.owner !== owner) return fail(owner, "clean");
  recordTurnSaveReceipt(owner, {
    status: "saved",
    changeId: built.changeId,
    owner: built.owner,
  });

  // Background phone edits save cleanly without touching or screenshotting any desktop tab.
  const saved = { applied: true, loaded: false };
  if (background) return saved;

  // A successful build can outlive its pane. Only the new document that painted this
  // change may supply proof, even if another document has the same editor id.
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
