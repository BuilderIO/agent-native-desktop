import { connectForCustomization } from "./installSession";
import { ModArtwork } from "./ModArtwork";
import { BackgroundChat } from "./BackgroundChat";
import { openWaitingInstall, runBackgroundAction, useBackgroundAction } from "./backgroundAction";
import { applyEditorUpdate } from "./installedAction";
import { markStoreStep } from "~/lib/storeMilestones";
import { LendAdvancedActions } from "./customModAdvanced";
import { trackDesktopEvent } from "../../lib/analytics";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { recoveryReceipt } from "./sourceRecovery";
import { useSourceRecovery } from "./useSourceRecovery";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, LoaderCircleIcon, PlusIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { recordPositiveMoment } from "../GitHubStarPrompt";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { ReviewedProgress, useWaitingOnYou } from "./ReviewedProgress";
import { ModIntent, type IntentDetails } from "../customApps/ModTransfer";
import { ModCode } from "./T3ModCard";
import { TeamSourceLine } from "./TeamMods";
import {
  formatLauncherError,
  mailCraftQuitMessage,
  unsupportedSourceChange,
} from "./launcherError";
import { editors, noteModChanges, setEditor, showCustomMods } from "./library";
import { Elapsed } from "./getProgress";
import { openModChat } from "./modAppChat";
import { source, type SourceStatus } from "./sourceClient";
import { useModRequest } from "./useModRequest";
import { useSourceChat } from "./useSourceChat";

export type EditionSwitchPending = {
  readonly kind: "failed" | "declined";
  readonly toLocal: boolean;
  readonly host: string;
};

type Props = {
  appId: string;
  name: string;
  version: string;
  visible: boolean;
  /** Whether the Mods drawer is open. Defaults to `visible`. */
  drawer?: boolean;
  needsReopen?: boolean;
  pendingSwitch?: EditionSwitchPending | undefined;
  onEditionChange: () => void;
};

type SessionState = {
  status: Partial<SourceStatus> | null;
  reviewPatch: string | null;
  /** What a file-imported mod says it is for; shown only while its patch is the one under review. */
  importReview: { patch: string; name: string; details: IntentDetails | undefined } | null;
  /** Who shared the team mod currently staged for review, so it never reads as a file or as reviewed. */
  teamSource: { patch: string; by: string; revision: number } | null;
  previewPatch: string;
  busy: string;
  busyKind: "prepare" | "build" | "upgrade" | "other" | null;
  busyStartedAt: number | null;
  error: string;
  note: string;
};

const emptyState: SessionState = {
  status: null,
  reviewPatch: null,
  importReview: null,
  teamSource: null,
  previewPatch: "",
  busy: "",
  busyKind: null,
  busyStartedAt: null,
  error: "",
  note: "",
};

// Keep in-flight build state outside React component lifecycles so closing the drawer or switching tabs never drops a long build.
const sessions = new Map<string, SessionState>();
const listeners = new Map<string, Set<() => void>>();
const editionCallbacks = new Map<string, () => void>();

function readSession(appId: string): SessionState {
  return sessions.get(appId) ?? emptyState;
}

function updateSession(appId: string, patch: Partial<SessionState>) {
  const next = { ...readSession(appId), ...patch };
  sessions.set(appId, next);
  const subs = listeners.get(appId);
  if (subs) {
    for (const fn of subs) fn();
  }
  return next;
}

// A community trial built from Custom mods can outlive the drawer and its chat.
// Only retire the very same build. The host also compares the complete diff.
function watchTrial(appId: string, trialId: string, patch: string, message: string) {
  let checking = false;
  const stop = () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", check);
  };
  const check = () => {
    if (checking) return;
    if (readSession(appId).previewPatch !== patch) return stop();
    checking = true;
    void source({ action: "modTrialBlocked", id: appId, trialId })
      .then(async (result) => {
        if (result.trialEnded) return stop();
        if (!result.blocked || readSession(appId).previewPatch !== patch) return;
        const status = await source({
          action: "editorDiscard",
          id: appId,
          reviewedPatch: patch,
          trialId,
        });
        stop();
        if (readSession(appId).previewPatch !== patch) return;
        updateSession(appId, { status, previewPatch: "", error: message });
        window.dispatchEvent(new Event("launcher-mods-changed"));
        window.dispatchEvent(new CustomEvent("launcher-trial-ended", { detail: appId }));
      })
      .catch(() => {})
      .finally(() => {
        checking = false;
      });
  };
  const timer = window.setInterval(check, 30000);
  window.addEventListener("focus", check);
}

function subscribeSession(appId: string, listener: () => void) {
  let subs = listeners.get(appId);
  if (!subs) {
    subs = new Set();
    listeners.set(appId, subs);
  }
  subs.add(listener);
  return () => {
    subs?.delete(listener);
  };
}

const subscribeEmpty = () => () => {};

export function EditorSourceMod(props: Props) {
  return <SourceSession key={props.appId + ":" + props.version} {...props} />;
}

function SourceSession({
  appId,
  name,
  version,
  visible,
  drawer = visible,
  needsReopen,
  pendingSwitch,
  onEditionChange,
}: Props) {
  const gt = useGT();
  const router = useRouter();
  const chat = useSourceChat(true);
  const recovery = useSourceRecovery(appId, "build");
  const state = useSyncExternalStore(
    (cb) => subscribeSession(appId, cb),
    () => readSession(appId),
  );
  // A reviewed mod can replace the saved build without changing the release version.
  // Hide cached Update controls until the active build has been checked.
  const updateAction = useBackgroundAction({
    appId,
    action: "update",
    modId: "source-edition",
  });
  const [checkedForUpdate, setCheckedForUpdate] = useState(false);
  if (checkedForUpdate && (!visible || needsReopen)) setCheckedForUpdate(false);
  const target = useSyncExternalStore(subscribeEmpty, () =>
    visible && drawer
      ? document.querySelector(`[data-style-controls="${CSS.escape(appId)}"]`)
      : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest reload callback registered so background build completion refreshes the editor frame.
  useEffect(() => {
    editionCallbacks.set(appId, onEditionChange);
    return () => {
      if (editionCallbacks.get(appId) === onEditionChange) {
        editionCallbacks.delete(appId);
      }
    };
  }, [appId, onEditionChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync managed source status (including any active background build) whenever the drawer opens.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: number | undefined;
    const requests = { latest: 0 };
    async function refresh() {
      window.clearTimeout(timer);
      const request = ++requests.latest;
      // A local operation owns its completion, even across an unmount. A late
      // status reply must not put a finished or rejected build back in progress.
      const session = readSession(appId);
      if (session.busy) return;
      try {
        const status = await source({ action: "editorStatus", id: appId });
        if (!active || request !== requests.latest || readSession(appId) !== session) return;
        updateSession(appId, { status });
        setCheckedForUpdate(!needsReopen);
        // A build started in another renderer has no local completion callback.
        if (status.building) timer = window.setTimeout(refresh, 2000);
      } catch {
        if (!active || request !== requests.latest || readSession(appId) !== session) return;
        updateSession(appId, {
          error: gt`Could not read source status. Try again.`,
        });
      }
    }
    const changed = () => void refresh();
    window.addEventListener("launcher-mods-changed", changed);
    void refresh();
    return () => {
      window.removeEventListener("launcher-mods-changed", changed);
      active = false;
      window.clearTimeout(timer);
    };
  }, [appId, visible, needsReopen, gt]);

  const isRunningBuild = Boolean(state.busy || state.status?.building);
  const startedAt = state.busyStartedAt ?? state.status?.buildStartedAt ?? null;

  const { status, reviewPatch, importReview, teamSource, busy, busyKind, error, note } = state;
  const coldBuild = status?.coldBuild !== false;
  const working = Boolean(
    status?.prepared ||
    status?.saved ||
    status?.previewing ||
    status?.building ||
    pendingSwitch ||
    reviewPatch !== null ||
    busy,
  );

  function setupInterrupted(reply: Partial<SourceStatus>) {
    if (reply.setupIssue === "failed" && !reply.blocked) {
      updateSession(appId, {
        error:
          reply.setupError ??
          gt`Could not set up ${{ name }} source. Check your connection and free space, then try again.`,
      });
    }
    if (reply.blocked === "identity") {
      updateSession(appId, {
        error: gt`Skyline cannot be edited yet. It needs its own Telegram API identity first.`,
      });
    }
    return !!reply.setupIssue;
  }

  async function run(
    label: string,
    kind: "prepare" | "build" | "upgrade" | "other",
    work: () => Promise<void>,
    failure?: string,
  ) {
    if (readSession(appId).busy) return;
    updateSession(appId, {
      error: "",
      note: "",
      busy: label,
      busyKind: kind,
      busyStartedAt: kind === "prepare" ? null : Date.now(),
    });
    try {
      await work();
    } catch (error) {
      const detail = formatLauncherError(error, "");
      const actionableDetail =
        (kind === "upgrade" &&
          /^(?:Could not merge saved |Keep or discard |Discard or keep |Source editing is pinned |The saved |The .* changed)/i.test(
            detail,
          )) ||
        (kind === "other" &&
          /^(?:The previous saved edition |Discard or keep |This mod |Roll back your |Update .* before adding |A file with that name )/i.test(
            detail,
          ))
          ? detail
          : "";
      const message =
        (appId === "mailcraft" &&
          detail === mailCraftQuitMessage() &&
          detail + " " + gt`Try again.`) ||
        unsupportedSourceChange(detail, gt) ||
        actionableDetail ||
        failure ||
        gt`Couldn’t finish this step. Try again or review your changes.`;
      updateSession(appId, { error: message });
      if (appId === "mailcraft" && detail === mailCraftQuitMessage()) {
        toastManager.add({ type: "error", title: detail });
      } else if (kind === "upgrade") {
        toastManager.add({
          type: "error",
          title: gt`${{ name }} update stopped`,
          description: message,
        });
      }
    }
    updateSession(appId, { busy: "", busyKind: null, busyStartedAt: null });
  }

  useModRequest(appId, edit);

  function edit(idea?: import("./useSourceChat").SetupSubmission) {
    return run(
      gt`Preparing ${{ name }}…`,
      "prepare",
      async () => {
        if (!(await connectForCustomization(appId, name))) return;
        const reply = await source({ action: "editorPrepare", id: appId }, () => {
          updateSession(appId, { busyStartedAt: Date.now() });
        });
        if (setupInterrupted(reply)) return;
        if (!reply.workspace) throw new Error("Missing workspace");
        if (idea) await chat(reply.workspace, "", undefined, idea);
        else await chat(reply.workspace, "");
        updateSession(appId, {
          reviewPatch: null,
          status: { ...readSession(appId).status, prepared: true },
        });
        if (!idea) setEditor(appId, true, { source: reply.workspace });
      },
      gt`Could not open the mod chat. Check your local server and try again.`,
    );
  }

  function inspect() {
    void run(
      gt`Reading changes…`,
      "other",
      async () => {
        const reply = await source({ action: "editorReview", id: appId });
        if (setupInterrupted(reply)) return;
        const patch = reply.patch ?? "";
        updateSession(appId, {
          reviewPatch: patch || null,
          note: patch ? "" : gt`No source changes found.`,
        });
      },
      editorSourceById(appId)?.kind !== "rust-trunk"
        ? gt`Could not read changes. Keep edits inside the allowed ${{ name }} source folders.`
        : gt`Could not read changes. Keep edits inside the editor web and crate source folders.`,
    );
  }

  async function buildPreview(patch: string, signal?: AbortSignal) {
    const result = await source({
      action: "editorPreview",
      id: appId,
      reviewedPatch: patch,
      ...(signal && { background: true }),
    });
    if (setupInterrupted(result) || signal?.aborted) return false;
    if (!result.previewing || !result.editionId) throw new Error("Unverified build");
    updateSession(appId, { status: result, previewPatch: patch, reviewPatch: null });
    if (result.trialId)
      watchTrial(appId, result.trialId, patch, gt`This mod was blocked and can’t be installed.`);
    editionCallbacks.get(appId)?.();
    return true;
  }

  function build() {
    void run(
      gt`Building ${{ name }} preview…`,
      "build",
      async () => {
        const before = readSession(appId);
        const expected = before.reviewPatch;
        if (!expected) return;
        const changed = (patch: string) => {
          updateSession(appId, {
            reviewPatch: patch || null,
            note: patch
              ? gt`Your edits changed. Review them again before building.`
              : gt`No source changes found.`,
          });
        };
        const review = await source({ action: "editorReview", id: appId }).catch(() => null);
        if (review && setupInterrupted(review)) return;
        if (review && review.patch !== expected) return changed(review.patch ?? "");
        if (review && (await buildPreview(expected).catch(() => null)) !== null) return;
        const result = await recovery.recover(
          review
            ? "Check a failed local mod build"
            : "Check a failed source review before building",
          async (signal) => {
            const stale = () => signal.aborted || readSession(appId) !== before;
            const stopped = recoveryReceipt("declined", "The build request changed.");
            if (stale()) return stopped;
            const latest = await source({ action: "editorStatus", id: appId });
            if (
              stale() ||
              !latest.prepared ||
              latest.building ||
              latest.updating ||
              latest.activeVersion !== before.status?.activeVersion ||
              latest.lastBuild?.outcome === "cancelled"
            )
              return stopped;
            const check = await source({ action: "editorReview", id: appId, background: true });
            if (stale() || setupInterrupted(check)) return stopped;
            if (check.patch !== expected) {
              changed(check.patch ?? "");
              return recoveryReceipt(
                "declined",
                "The source changed. Leave the new changes for review before running any code.",
              );
            }
            // A failed read can now proceed. A failed compile needs a changed build input.
            if (review && !(before.status?.coldBuild === true && latest.coldBuild === false))
              return recoveryReceipt(
                "failed",
                "The build failed and the inputs are unchanged. Preserve the edits and previous edition. Diagnose without rerunning unchanged code or writing files.",
              );
            if (!(await buildPreview(expected, signal))) return stopped;
            return recoveryReceipt(
              "ok",
              "Verified a new local build of the approved changes. It has not been saved.",
            );
          },
        );
        if (result.status !== "ok" && readSession(appId) === before)
          updateSession(appId, { error: gt`Build failed` });
      },
      gt`Build failed`,
    );
  }

  function change(action: "editorSave" | "editorDiscard" | "editorRollback" | "editorUpgrade") {
    void run(
      gt`Updating ${{ name }}…`,
      action === "editorUpgrade" ? "upgrade" : "other",
      async () => {
        const snapshot = readSession(appId);
        const packaged = editors.some((app) => app.id === appId && app.web);
        if (action === "editorUpgrade") {
          const result = await runBackgroundAction({
            appId,
            modId: "source-edition",
            action: "update",
            title: gt`Update ${{ name }}`,
            execute: (signal) => applyEditorUpdate(appId, signal),
          });
          if (result.status === "declined") return;
          if (result.status === "busy" && router && (await openWaitingInstall(router, appId)))
            return;
          if (result.status !== "ok") {
            if (result.status === "unavailable")
              updateSession(appId, { error: gt`Connect AI to continue.` });
            else throw new Error(result.message);
            return;
          }
          const fresh = await source({ action: "editorStatus", id: appId });
          if (
            fresh.preview ||
            fresh.previewing ||
            fresh.updatePending ||
            readSession(appId).reviewPatch
          )
            return;
          updateSession(appId, { status: fresh });
          if (
            !packaged &&
            !document.querySelector(
              'iframe[data-editor-id="' + CSS.escape(appId) + '"][data-unsaved-changes="true"]',
            )
          )
            editionCallbacks.get(appId)?.();
          window.dispatchEvent(new Event("launcher-mods-changed"));
          return;
        }
        let reviewedPatch = snapshot.reviewPatch ?? snapshot.previewPatch;
        const inactivePreviewId = snapshot.status?.inactivePreviewId;
        if (action === "editorDiscard" && inactivePreviewId) {
          if (
            !(await requestConfirmDialog(gt`Discard changes and restore the saved app?`, {
              variant: "destructive",
            }))
          )
            return;
        } else if (action === "editorDiscard") {
          if (
            !(await requestConfirmDialog(gt`Discard all unsaved source changes to ${{ name }}?`, {
              variant: "destructive",
            }))
          ) {
            return;
          }
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          const patch = current.patch ?? "";
          if (!patch && snapshot.status?.previewing) reviewedPatch = "";
          if (patch !== reviewedPatch) {
            updateSession(appId, {
              reviewPatch: patch || null,
              note: gt`Your edits changed. Review them again before discarding.`,
            });
            return;
          }
        }
        if (action === "editorRollback") {
          const current = await source({ action: "editorReview", id: appId });
          if (setupInterrupted(current)) return;
          if (current.patch) {
            updateSession(appId, {
              reviewPatch: current.patch,
              note: gt`Discard or keep your unsaved edits before rolling back.`,
            });
            return;
          }
          if (!(await requestConfirmDialog(gt`Restore the previous version of ${{ name }}?`))) {
            return;
          }
        }
        const reply = await source(
          action === "editorDiscard"
            ? {
                action,
                id: appId,
                ...(inactivePreviewId ? { inactivePreviewId } : { reviewedPatch }),
              }
            : { action, id: appId },
        );
        if (setupInterrupted(reply)) return;
        trackDesktopEvent("desktop.mod.custom_action", {
          appId,
          modKind: "custom_source",
          action,
          outcome: "succeeded",
        });
        if (action === "editorSave") {
          markStoreStep("customization-kept");
          void recordPositiveMoment(readPrimaryEnvironmentId());
        }
        updateSession(appId, {
          status: reply,
          reviewPatch: null,
          importReview: null,
          teamSource: null,
          previewPatch: "",
          note:
            action === "editorSave"
              ? gt`Saved version`
              : reply.dirty
                ? gt`Your edits changed. Review them again before discarding.`
                : "",
        });
        if (packaged && action === "editorRollback")
          noteModChanges([{ appId, id: "source-edition", update: true }]);
        else editionCallbacks.get(appId)?.();
        window.dispatchEvent(new Event("launcher-mods-changed"));
      },
      action === "editorSave"
        ? gt`Could not keep this preview. Review changes and build again.`
        : action === "editorUpgrade"
          ? gt`Could not update ${{ name }} with your saved edits. Your current edition is still active; update or roll back your edits in Mods, then try again.`
          : undefined,
    );
  }

  const updateTarget = target?.closest("aside")?.querySelector("[data-editor-update]");
  const updating = busyKind === "upgrade" || (status?.building && status.buildAction === "upgrade");
  const activeThread = updating
    ? updateAction?.activeThread
    : busyKind === "build"
      ? recovery.activeThread
      : undefined;
  const waiting = useWaitingOnYou(activeThread);
  const canUpdate =
    checkedForUpdate &&
    status?.updatePending &&
    !status.previewing &&
    !status.preview &&
    !reviewPatch &&
    !needsReopen;

  const lend = (
    <LendAdvancedActions
      appId={appId}
      latest={canUpdate ? () => change("editorUpgrade") : undefined}
      review={
        status?.prepared || status?.previewing
          ? () => {
              showCustomMods();
              inspect();
            }
          : undefined
      }
      restore={status?.canRollback ? () => change("editorRollback") : undefined}
    />
  );
  if (!target) return lend;
  return (
    <>
      {lend}
      {createPortal(
        <section
          data-style-edit={working || undefined}
          className="space-y-3 text-sm"
          aria-busy={isRunningBuild}
        >
          {updateTarget &&
            (updating || (status?.saved && canUpdate)) &&
            createPortal(
              <div className="flex items-center gap-3 rounded-xl border p-3">
                <div className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{name}</span>
                  <p role="status" className="text-xs text-muted-foreground">
                    {updating ? (waiting ? waiting.label : gt`Updating…`) : gt`Update available`}
                  </p>
                </div>
                {updating ? (
                  waiting && activeThread ? (
                    <Button
                      size="sm-pill"
                      variant="secondary"
                      onClick={() => void openModChat(router, activeThread)}
                    >
                      {waiting.action}
                    </Button>
                  ) : (
                    <ReviewedProgress label={gt`Updating…`} name={name} />
                  )
                ) : (
                  <Button
                    size="sm-pill"
                    variant="secondary"
                    disabled={isRunningBuild}
                    aria-label={gt`Update ${{ name }}`}
                    onClick={() => change("editorUpgrade")}
                  >
                    {gt`Update`}
                  </Button>
                )}
              </div>,
              updateTarget,
            )}
          {working ? (
            <div className="flex items-center gap-3 pb-1">
              <ModArtwork small id={appId + ":custom-source"} />
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold tracking-tight">
                  {status?.communityDraftTitle || gt`Custom source mod`}
                </h3>
                {status?.saved && !status.previewing && !isRunningBuild && !needsReopen ? (
                  status.activeVersion && version && status.activeVersion !== version ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      {status.canRollback
                        ? gt`Saved build is for ${{ savedVersion: status.activeVersion }}, while ${{ installedVersion: version }} is installed. Roll back here or update in Updates.`
                        : gt`Saved build is for ${{ savedVersion: status.activeVersion }}, while ${{ installedVersion: version }} is installed. Update in Updates to use your saved build.`}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">{gt`Running your saved build`}</p>
                  )
                ) : null}
              </div>
            </div>
          ) : null}

          {isRunningBuild && (busyKind !== "prepare" || state.busyStartedAt !== null) ? (
            <div role="status" className="space-y-1.5 rounded-lg bg-muted p-3 text-xs">
              <p className="flex items-center gap-2 font-medium">
                {waiting ? null : <LoaderCircleIcon className="size-4 shrink-0 animate-spin" />}
                <span className="min-w-0 flex-1">
                  {waiting
                    ? waiting.label
                    : busy ||
                      (status?.buildAction === "upgrade"
                        ? gt`Updating ${{ name }}…`
                        : gt`Building ${{ name }} preview…`)}
                </span>
                {startedAt !== null ? (
                  <Elapsed key={startedAt} paused={!!waiting} minSeconds={0} />
                ) : null}
                {waiting && activeThread ? (
                  <Button
                    size="compact"
                    variant="outline"
                    onClick={() => void openModChat(router, activeThread)}
                  >
                    {waiting.action}
                  </Button>
                ) : null}
              </p>
              {!waiting && (busyKind === "build" || busyKind === "upgrade" || status?.building) ? (
                <p className="leading-relaxed text-muted-foreground">
                  {coldBuild
                    ? gt`The first build compiles the app from source. You can keep working and return here anytime.`
                    : gt`Rebuilding from your local cache. You can keep working and return here anytime.`}
                </p>
              ) : null}
            </div>
          ) : null}

          {pendingSwitch ? (
            <div
              role={pendingSwitch.kind === "failed" ? "alert" : "status"}
              className="space-y-2 rounded-lg border bg-muted/40 p-3 text-xs"
            >
              <p className="leading-relaxed text-muted-foreground">
                {pendingSwitch.kind === "failed"
                  ? gt`Could not check the ${{ name }} edition status. Your live board was kept open.`
                  : pendingSwitch.toLocal
                    ? gt`Your local ${{ name }} build is ready. Export any unsaved work on ${{ host: pendingSwitch.host }}, then switch when ready.`
                    : gt`${{ name }} was reset to the website. Export any unsaved local work, then switch back to ${{ host: pendingSwitch.host }} when ready.`}
              </p>
              <Button size="compact" variant="outline" onClick={onEditionChange}>
                {pendingSwitch.kind === "failed"
                  ? gt`Retry switch`
                  : pendingSwitch.toLocal
                    ? gt`Switch to local edition`
                    : gt`Switch to website`}
              </Button>
            </div>
          ) : null}

          {waiting && updating ? null : (
            <BackgroundChat appId={appId} modId="source-edition" action="update" />
          )}
          {error ? (
            <p role="alert" className="wrap-anywhere text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {recovery.open && !(waiting && busyKind === "build") ? (
            <Button size="compact" variant="outline" onClick={recovery.open}>
              {gt`Open repair chat`}
            </Button>
          ) : null}

          {note ? (
            <p role="status" className="text-xs text-muted-foreground">
              {note}
            </p>
          ) : null}

          <fieldset disabled={isRunningBuild} className="min-w-0 space-y-2.5 disabled:opacity-60">
            {canUpdate ? (
              <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">
                  {gt`A newer ${{ name }} release is available. Replay your source edits onto it.`}
                </p>
                <Button size="compact" variant="outline" onClick={() => change("editorUpgrade")}>
                  {gt`Update and replay`}
                </Button>
              </div>
            ) : null}

            {reviewPatch ? (
              <>
                {teamSource?.patch === reviewPatch ? (
                  <TeamSourceLine by={teamSource.by} revision={teamSource.revision} />
                ) : null}
                {importReview?.patch === reviewPatch ? (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">{importReview.name}</p>
                    <ModIntent details={importReview.details} importing={false} />
                  </div>
                ) : null}
                {isRunningBuild ? null : <ModCode patch={reviewPatch} />}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {gt`Preview builds and runs this code locally. Only build changes you trust.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="compact" className="flex-1" onClick={build}>
                    {gt`Build preview`}
                  </Button>
                  <Button size="compact" variant="outline" onClick={() => change("editorDiscard")}>
                    {gt`Discard`}
                  </Button>
                </div>
              </>
            ) : status?.previewing || status?.inactivePreviewId ? (
              <div className="space-y-3 rounded-xl border bg-muted/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="font-medium">{gt`Preview`}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {status.inactivePreviewId && status.prepared && (
                    <Button
                      size="compact"
                      className="flex-1"
                      onClick={inspect}
                    >{gt`Review changes`}</Button>
                  )}
                  {status.previewing && (
                    <Button size="compact" className="flex-1" onClick={() => change("editorSave")}>
                      <CheckIcon />
                      {gt`Keep`}
                    </Button>
                  )}
                  <Button
                    size="compact"
                    className="flex-1"
                    variant="outline"
                    onClick={() => change("editorDiscard")}
                  >
                    {gt`Discard`}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {!working && (
                  <p role="status" className="py-2 text-sm text-muted-foreground">
                    {gt`No custom mods yet.`}
                  </p>
                )}
                <Button className="w-full" variant="outline" onClick={() => edit()}>
                  <PlusIcon />
                  {gt`Create a mod`}
                </Button>
              </div>
            )}
          </fieldset>
        </section>,
        target,
      )}
    </>
  );
}
