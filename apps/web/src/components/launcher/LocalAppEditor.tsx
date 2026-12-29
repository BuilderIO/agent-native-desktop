import { trackDesktopEvent } from "../../lib/analytics";
import { AppOptionsMenu } from "./AppOptionsMenu";
import { AppPublishing, AppListingPane } from "./CommunityApps";
import {
  cancelGuestFrameFocus,
  fulfillGuestFrameFocus,
  registerAppCaptureTarget,
} from "@agent-native/shell";
import { readBuildBeforeRemoval } from "./appThread";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  FolderOutputIcon,
  EyeIcon,
  PanelLeftIcon,
  PencilIcon,
  PanelsTopLeftIcon,
  RotateCcwIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { observeResize } from "~/lib/observeResize";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useProject, readThreadShell, useQuietThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { recordPositiveMoment, recordStarPromptFriction } from "../GitHubStarPrompt";
import { toastManager } from "../ui/toast";
import { Badge } from "../ui/badge";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { MenuItem, MenuSeparator } from "../ui/menu";
import {
  attachBuildThread,
  canPublishApp,
  takeAppPublication,
  reviewAppListing,
  forgetLocalApp,
  isBlockedLocalApp,
  localAppEdition,
  liveTab,
  readLocalApps,
  revealBuiltApp,
  setEditor,
  subscribeVerifiedLocalPreview,
  toggleEditorChat,
  updateLocalApp,
  useLibrary,
  type LocalApp,
  type LocalAppEdition,
} from "./library";
import { recoveryReceipt } from "./sourceRecovery";
import { useSourceRecovery } from "./useSourceRecovery";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";
import { trackPublishIntent } from "~/lib/publishIntent";
import { prepareAppListing } from "./publicationChat";
import { useSourceChat } from "./useSourceChat";

async function recordCommunityInstall(id: string) {
  const { github } = await source({ action: "githubStatus", id });
  if (!github || github.isPrivate) return;
  const { listings } = await source({ action: "communityList" });
  const listing = listings?.find(
    (row) =>
      row.repo.toLowerCase() === github.repo.toLowerCase() && row.revision === github.revision,
  );
  if (listing) trackDesktopEvent("desktop.app.installed", { appId: "community:" + listing.id });
}

type Change = "localSave" | "localDiscard" | "localRollback" | "localRemove";

const hostPathPattern = /(?:^|[\s("'])(?:\/[\w.-]+\/|[A-Za-z]:\\)/;

function safeLocalError(error: unknown, fallback: string): string {
  const cleaned = formatLauncherError(error, "");
  if (!cleaned || hostPathPattern.test(cleaned)) return fallback;
  return cleaned;
}

function LocalAppIsolatedView({
  id,
  url,
  visible,
  hidden,
  onReady,
  onFailure,
}: {
  id: string;
  url: string;
  visible: boolean;
  hidden: boolean;
  onReady?: (() => void) | undefined;
  onFailure: (error: unknown) => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const readyCallback = useStableCallback(() => onReady?.());
  const failedCallback = useStableCallback(onFailure);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opens and disposes the top-level cross-origin-isolated WebContentsView for this local app edition.
  useEffect(() => {
    let cancelled = false;
    void source({ action: "localViewOpen", id, reviewedUrl: url }).then(
      () => {
        if (cancelled) return;
        setOpened(true);
        readyCallback();
      },
      (error) => {
        if (!cancelled) failedCallback(error);
      },
    );
    return () => {
      cancelled = true;
      void source({ action: "localViewClose", id, reviewedUrl: url }).catch(() => {});
    };
  }, [id, url, readyCallback, failedCallback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes the native WebContentsView bounds with the layout slot and yields to shell overlays.
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !visible || !opened) return;
    let previous = "";
    let shown = false;
    let turn = 0;
    const picture = (still: string) => {
      node.style.backgroundImage = still && `url("${still}")`;
      node.style.backgroundSize = still && "100% 100%";
    };
    const place = (rect: { x: number; y: number; width: number; height: number } | null) => {
      shown = rect !== null;
      return source({ action: "localViewBounds", id, reviewedUrl: url, rect }).catch(() => {});
    };
    const layout = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const blocked = Array.from(
        document.querySelectorAll(
          '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"],[data-quit-overlay]',
        ),
      ).some((item) => item.getClientRects().length > 0);
      const rect = blocked || !width || !height ? null : { x, y, width, height };
      const key = JSON.stringify(rect);
      if (key === previous) return;
      previous = key;
      turn = turn + 1;
      const current = turn;
      if (rect || !blocked || !shown) {
        void place(rect).then(() => {
          if (current === turn) picture("");
        });
        return;
      }
      void source({ action: "localViewBounds", id, reviewedUrl: url, still: true })
        .then(
          ({ still }) => {
            if (current === turn && still) picture(still);
          },
          () => undefined,
        )
        .then(() => {
          if (current === turn) void place(null);
        });
    };
    const stopResize = observeResize(node, layout);
    const overlays = new MutationObserver(layout);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-modal", "role", "data-open", "data-closed"],
    });
    layout();
    return () => {
      turn = turn + 1;
      picture("");
      stopResize();
      overlays.disconnect();
      void source({ action: "localViewBounds", id, reviewedUrl: url, rect: null }).catch(() => {});
    };
  }, [id, url, visible, opened]);

  return (
    <div ref={slot} hidden={hidden} data-launcher-coi-view={id} className="min-h-0 w-full flex-1" />
  );
}

export function LocalAppEditor({
  app,
  url,
  crossOriginIsolated = false,
  downloads = false,
  buildDraft,
  buildThread,
  actionsHost,
  visible = true,
  chatVisible,
}: {
  app: LocalApp;
  url: string;
  crossOriginIsolated?: boolean | undefined;
  downloads?: boolean | undefined;
  buildDraft?: DraftId | undefined;
  buildThread?: string | undefined;
  actionsHost: HTMLDivElement | null;
  visible?: boolean;
  chatVisible: boolean;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const chat = useSourceChat();
  const router = useRouter();
  const target = useThreadRouteTarget();
  const { active, sideChat, appPublication, panel, appPaneHidden, pickerOpen } = useLibrary();
  const attached = active === app.id && sideChat;
  const [draft, setDraft] = useState(
    buildDraft ?? (chatVisible && target?.kind === "draft" ? target.draftId : null),
  );
  const promoted = useComposerDraftStore((store) =>
    draft
      ? (store.getPromotedDraftRedirect(draft) ?? store.getDraftSession(draft)?.promotedTo ?? null)
      : null,
  );
  const threadRef = attached && target?.kind === "server" ? target.threadRef : promoted;
  const thread = useQuietThreadShell(threadRef);
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata);
  const [rename, setRename] = useState<string | null>(null);
  const restored = !app.saved && app.hasPreview ? url : "";
  const [preview, setPreview] = useState(restored);
  const [previewCoi, setPreviewCoi] = useState(!!restored && crossOriginIsolated);
  const [previewDownloads, setPreviewDownloads] = useState(!!restored && downloads);
  const [canSave, setCanSave] = useState(!!restored);
  const [blockedUpdate, setBlockedUpdate] = useState(false);
  const [blocked, setBlocked] = useState(!!app.blocked);
  const restricted = blocked || blockedUpdate;
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app pane is hidden until its first preview loads.
  useEffect(() => {
    if (error && attached && !visible) toastManager.add({ type: "error", title: error });
  }, [error, attached, visible]);
  const primary = usePrimaryEnvironmentId();
  const project = useProject(
    thread && threadRef
      ? {
          environmentId: threadRef.environmentId,
          projectId: thread.projectId,
        }
      : null,
  );
  const writing =
    (!project?.isScratch ||
      (!!app.installChat && !!threadRef && app.buildThread === scopedThreadKey(threadRef))) &&
    threadRuntimeIsActive(thread?.runtime);
  const id = app.localId;
  const recovery = useSourceRecovery(app.id, "local-edit");
  const [checking, setChecking] = useState(false);
  const generation = useRef(0);
  const current = useStableCallback(
    (attempt: number) => generation.current === attempt && liveTab(app.id)?.app === app && !writing,
  );

  function syncTitle(name: string) {
    const current = threadRef && readThreadShell(threadRef);
    if (!current || current.title === name) return;
    // Only the app's own title follows subsequent renames. Keep custom chat titles.
    const generatedBuildTitle =
      !app.saved &&
      promoted?.threadId === current.id &&
      promoted.environmentId === current.environmentId &&
      !current.titleRenamed;
    if (!generatedBuildTitle && current.title !== app.name) return;
    void updateMetadata({
      environmentId: current.environmentId,
      input: { threadId: current.id, title: name },
    });
  }

  const promotedKey = buildDraft && promoted ? scopedThreadKey(promoted) : app.buildThread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist the promoted chat with its workspace before the agent writes any files.
  useEffect(() => {
    if (
      !promotedKey ||
      blocked ||
      buildThread ||
      app.hasPreview ||
      preview ||
      url ||
      app.saved ||
      liveTab(app.id)?.app !== app
    )
      return;
    void attachBuildThread(app, promotedKey).catch(() => {
      toastManager.add({
        type: "error",
        title: gt`Couldn’t finish this step. Try again or review your changes.`,
      });
    });
  }, [app, blocked, buildThread, promotedKey, preview, url, gt]);

  // A completed turn can be a question or a plan. Only a validated snapshot
  // from this draft's own promoted thread may open the preview.
  const buildRun =
    !blocked &&
    !preview &&
    !app.saved &&
    buildThread &&
    chatVisible &&
    !writing &&
    target?.kind === "server" &&
    buildThread === scopedThreadKey(target.threadRef) &&
    !thread?.hasPendingApprovals &&
    !thread?.hasPendingUserInput &&
    thread?.latestRun?.status === "completed"
      ? thread.latestRun.runId
      : null;
  const requested = useRef<{
    run: string;
    recovering?: boolean;
    edition: Promise<LocalAppEdition>;
  } | null>(null);
  const [ready, setReady] = useState<{ run: string; edition: LocalAppEdition } | null>(null);
  const initialOpen = useRef(false);
  const [verified, setVerified] = useState<LocalAppEdition | null>(null);
  const stopIfBlocked = useStableCallback((err: unknown) => {
    const update =
      app.saved && formatLauncherError(err, "").endsWith("This app update was blocked for safety.");
    if (!update && !isBlockedLocalApp(err)) return false;
    generation.current++;
    setChecking(false);
    setCanSave(false);
    setVerified(null);
    if (app.saved) setPreview("");
    if (update) setBlockedUpdate(true);
    else setBlocked(true);
    return true;
  });
  function acceptPreview(next: LocalAppEdition) {
    if (restricted) return;
    setError("");
    setVerified(null);
    setPreview(next.url);
    setPreviewCoi(next.crossOriginIsolated);
    setPreviewDownloads(next.downloads);
    setCanSave(true);
    if (app.saved) return;
    void readLocalApps().then(
      (apps) => {
        const draft = apps.find((item) => item.localId === id);
        if (!draft || draft.saved || draft.name === app.name || liveTab(app.id)?.app !== app)
          return;
        updateLocalApp({ ...app, name: draft.name }, url, {
          crossOriginIsolated: next.crossOriginIsolated,
          downloads: next.downloads,
        });
        syncTitle(draft.name);
      },
      () => {},
    );
  }
  const recoverBuild = useStableCallback(
    async (failure: string, run: string | null = null, saving = false) => {
      const attempt = ++generation.current;
      recordStarPromptFriction();
      setChecking(true);
      setVerified(null);
      setCanSave(false);
      const result = await recovery
        .recover(
          saving
            ? "Verify pending local edits after saving failed"
            : "Verify local edits after the build failed",
          async (signal) => {
            const stale = () => signal.aborted || !current(attempt);
            const stopped = recoveryReceipt("declined", "The app or edits changed.");
            if (stale()) return stopped;
            const { workspace } = await source({ action: "localWorkspace", id });
            if (stale() || !workspace) return stopped;
            const reply = await source({
              action: "localVerify",
              workspace,
              id,
              background: true,
            }).catch((err) => {
              if (stale() || stopIfBlocked(err)) return;
              throw err;
            });
            if (!reply || stale()) return stopped;
            const { verification, downloads } = reply;
            if (
              verification?.appId !== id ||
              verification.status !== "ready" ||
              !verification.previewUrl
            ) {
              const blocker = verification?.snapshotError
                ? "The pending files could not be staged. Check the entry point and whether the edits changed."
                : verification?.blank
                  ? "The app launched with a blank page. Check the entry point and local assets."
                  : "The pending edition did not pass launch verification. Check local assets and startup errors.";
              return recoveryReceipt(
                "failed",
                blocker + " Preserve existing edits and the saved app.",
              );
            }
            const edition = {
              url: verification.previewUrl,
              crossOriginIsolated: verification.crossOriginIsolated === true,
              downloads: downloads === true,
            };
            setError("");
            if (run) setReady({ run, edition });
            else if (preview || url) setVerified(edition);
            else acceptPreview(edition);
            return recoveryReceipt(
              "ok",
              "The pending app launched and passed verification. It has not been saved. Leave it for review.",
            );
          },
        )
        .catch(() => undefined);
      setChecking(false);
      if (current(attempt) && result?.status !== "ok") setError(failure);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Snapshot the local workspace once per settled build turn, even across route changes.
  useEffect(() => {
    if (!buildRun) return;
    let current = true;
    if (requested.current?.run !== buildRun) {
      setError("");
      requested.current = { run: buildRun, edition: localAppEdition("localPreview", id) };
    }
    void requested.current.edition.then(
      (edition) => {
        if (current) {
          setError("");
          setReady({ run: buildRun, edition });
        }
      },
      (err) => {
        if (!current || stopIfBlocked(err)) return;
        const cleaned = safeLocalError(err, "");
        // No index yet (e.g. a question or plan turn): wait for the next turn without alerting.
        if (/Create public\/index\.html/i.test(formatLauncherError(err, ""))) return;
        if (requested.current?.run !== buildRun || requested.current.recovering) return;
        requested.current.recovering = true;
        void recoverBuild(cleaned || gt`Build failed`, buildRun);
      },
    );
    return () => {
      current = false;
    };
  }, [buildRun, id, gt, recoverBuild, stopIfBlocked]);
  const staged = ready?.run === buildRun ? ready.edition : null;
  const acceptVerifiedPreview = useStableCallback((next: LocalAppEdition) => {
    acceptPreview(next);
  });
  const withdrawVerifiedPreview = useStableCallback(() => {
    setVerified(null);
    setPreview("");
    setPreviewCoi(false);
    setPreviewDownloads(false);
    setCanSave(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stage verified previews created by agent_native_app_verify_import directly in this editor.
  useEffect(
    () =>
      subscribeVerifiedLocalPreview(id, (stagedPreview) => {
        generation.current++;
        setChecking(false);
        if (!stagedPreview.url) {
          withdrawVerifiedPreview();
          return;
        }
        acceptVerifiedPreview({
          url: stagedPreview.url,
          crossOriginIsolated: stagedPreview.crossOriginIsolated,
          downloads: Boolean(stagedPreview.downloads),
        });
      }),
    [id, acceptVerifiedPreview, withdrawVerifiedPreview],
  );
  const canReveal = active === app.id && panel === "chat" && !appPaneHidden && !pickerOpen;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A blocked import needs the removal screen even if verification never produced a preview.
  useEffect(() => {
    if ((blocked || preview) && buildThread && canReveal && !app.saved)
      revealBuiltApp(app.id, buildThread);
  }, [preview, blocked, buildThread, canReveal, app.saved, app.id]);
  function revealPreview() {
    if (!staged || !buildThread || !revealBuiltApp(app.id, buildThread)) return;
    acceptPreview(staged);
  }

  const lastListing = useRef<{ id: string; stamp: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check listing metadata when a local source turn settles, without reading app content.
  useEffect(() => {
    if (restricted || !visible || !app.saved || !chatVisible || writing || appPublication) return;
    let live = true;
    void source({ action: "communityStamp", id }).then(
      ({ proposalStamp }) => {
        if (!live || proposalStamp === undefined) return;
        const previous = lastListing.current;
        lastListing.current = { id, stamp: proposalStamp };
        if (previous?.id === id && proposalStamp && previous.stamp !== proposalStamp)
          reviewAppListing(app.id, proposalStamp);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [restricted, id, visible, app.id, app.saved, chatVisible, writing, appPublication]);

  async function run(work: () => Promise<void>, failure: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (err) {
      recordStarPromptFriction();
      setError(safeLocalError(err, failure));
    }
    setBusy(false);
  }

  async function toggleChat() {
    // Recent can restore a conversation without the draft that first opened it.
    if (attached) return toggleEditorChat();
    if (promoted && thread && !thread.archivedAt) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(promoted),
      });
    } else if (draft && !promoted && useComposerDraftStore.getState().getDraftSession(draft)) {
      await router.navigate({ to: "/draft/$draftId", params: { draftId: draft } });
    } else {
      const { workspace } = await source({ action: "localWorkspace", id });
      if (!workspace) {
        setError(gt`Could not open the app workspace.`);
        return;
      }
      setDraft(await chat(workspace, ""));
    }
    setEditor(app.id, true);
  }

  const publish = useStableCallback((clicked: boolean) => {
    if (restricted || !visible || !actionsHost || !canPublishApp(app) || busy || writing || preview)
      return;
    if (clicked) trackPublishIntent("app", "app_chat");
    void run(() => prepareAppListing(app.id, actionsHost), gt`Could not load the listing.`);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume the My Apps request after the editor joins its chat.
  useEffect(() => {
    if (!visible || appPublication !== "prepare" || !actionsHost || !attached) return;
    // AppRecent owns the initial workspace and conversation. Starting a second one races project creation.
    if (takeAppPublication(app.id)) publish(false);
  }, [visible, appPublication, actionsHost, app.id, attached, publish]);

  function inspect() {
    return run(
      async () => {
        const attempt = ++generation.current;
        setVerified(null);
        setCanSave(false);
        const edition = await localAppEdition("localPreview", id).catch(async (err) => {
          if (current(attempt) && !stopIfBlocked(err))
            await recoverBuild(safeLocalError(err, gt`Build failed`));
        });
        if (edition && current(attempt)) acceptPreview(edition);
      },
      gt`Build failed`,
    );
  }

  async function readSaved() {
    const [edition, apps] = await Promise.all([
      localAppEdition("localOpen", id).catch((err) => {
        stopIfBlocked(err);
        throw err;
      }),
      readLocalApps(),
    ]);
    const saved = apps.find((item) => item.localId === id && item.saved);
    return saved && { saved, edition };
  }

  async function reopen(initial = false) {
    const attempt = ++generation.current;
    setVerified(null);
    setCanSave(false);
    let refreshed = initial ? undefined : await readSaved().catch(() => undefined);
    if (!current(attempt)) return;
    if (!refreshed) {
      recordStarPromptFriction();
      setChecking(true);
      // The write already committed. Only read the saved edition, never replay the change.
      await recovery
        .recover("Reopen the saved local app after loading failed", async (signal) => {
          if (signal.aborted || !current(attempt))
            return recoveryReceipt("declined", "The app changed.");
          const result = await readSaved().catch(() => undefined);
          if (signal.aborted || !current(attempt))
            return recoveryReceipt("declined", "The app changed.");
          refreshed = result;
          return result
            ? recoveryReceipt("ok", "The saved app and its entry point are available again.")
            : recoveryReceipt(
                "failed",
                "The saved edition could not be loaded. Keep the current app open and its files intact. Do not repeat the write.",
              );
        })
        .catch(() => undefined);
      setChecking(false);
      if (!current(attempt)) return;
      if (!refreshed) {
        if (!app.saved) {
          initialOpen.current = true;
          updateLocalApp({ ...app, saved: true }, url);
        }
        setError(gt`Could not reopen this app. Try again from My Apps.`);
        return;
      }
    }
    const { saved, edition } = refreshed;
    updateLocalApp(saved, edition.url, edition);
    setBlocked(false);
    setBlockedUpdate(false);
    syncTitle(saved.name);
    setVerified(null);
    setPreview("");
    setPreviewCoi(false);
    setPreviewDownloads(false);
    setCanSave(false);
    setError("");
    setRevision((value) => value + 1);
    return saved;
  }

  const recoverOpen = useStableCallback(reopen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A restored tab has no URL if the desktop failed to open its saved edition.
  useEffect(() => {
    if (
      blocked ||
      !app.saved ||
      url ||
      initialOpen.current ||
      (project?.isScratch && recovery.open)
    )
      return;
    initialOpen.current = true;
    void recoverOpen(true);
  }, [blocked, app.saved, url, recoverOpen, project?.isScratch, recovery.open]);

  // Like built-in apps, a saved app keeps what an auto-mode turn wrote: build it, save it
  // and reload only when the version changed. Stricter modes keep Preview and Save manual.
  const autoSave =
    !restricted &&
    !buildDraft &&
    app.saved &&
    !!project &&
    !project.isScratch &&
    threadRef?.environmentId === primary &&
    (thread?.runtimeMode === "auto" || thread?.runtimeMode === "full-access");
  const latestRun = thread?.latestRun;
  const runKey =
    threadRef && latestRun
      ? JSON.stringify([threadRef.environmentId, threadRef.threadId, latestRun.runId])
      : null;
  const settledRun =
    !writing &&
    !thread?.hasPendingApprovals &&
    !thread?.hasPendingUserInput &&
    latestRun?.status === "completed";
  const pendingSave = useRef<string | null>(null);
  const attemptedSave = useRef<string | null>(null);
  const maySave = useStableCallback(
    (key: string) =>
      autoSave && settledRun && runKey === key && primary === readPrimaryEnvironmentId(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume the saved app's own Auto turn after the editor or renderer reloads.
  useEffect(() => {
    if (!autoSave || !runKey) return;
    const storageKey = `agent-native:local-app-auto-save:${id}`;
    if (writing) {
      if (pendingSave.current === runKey || attemptedSave.current === runKey) return;
      generation.current++;
      pendingSave.current = runKey;
      try {
        sessionStorage.setItem(storageKey, runKey);
      } catch {
        // The open editor can still track saves when session storage is unavailable.
      }
      return;
    }
    if (!settledRun || attemptedSave.current === runKey) return;
    let pending = pendingSave.current;
    try {
      if (pending === null) pending = sessionStorage.getItem(storageKey);
    } catch {
      // The open editor can still track saves when session storage is unavailable.
    }
    if (pending !== runKey) return;
    attemptedSave.current = runKey;
    const attempt = ++generation.current;
    void source({ action: "localWorkspace", id })
      .then(async ({ workspace }) => {
        if (
          !workspace ||
          project.workspaceRoot !== workspace ||
          !current(attempt) ||
          !maySave(runKey)
        )
          return;
        const edition = await localAppEdition("localPreview", id);
        if (!current(attempt) || !maySave(runKey)) return;
        const { changed } = await source({ action: "localSave", id, reviewedUrl: edition.url });
        if (changed === undefined) throw new Error("Unconfirmed save");
        if (changed && current(attempt)) await recoverOpen();
      })
      .catch((err) => {
        if (current(attempt) && maySave(runKey) && !stopIfBlocked(err))
          return recoverBuild(safeLocalError(err, gt`Could not save`), null, true);
      })
      .finally(() => {
        if (pendingSave.current === runKey) pendingSave.current = null;
        try {
          if (sessionStorage.getItem(storageKey) === runKey) sessionStorage.removeItem(storageKey);
        } catch {
          // A storage failure does not affect an already completed save.
        }
      });
  }, [
    writing,
    settledRun,
    autoSave,
    project,
    id,
    gt,
    recoverOpen,
    runKey,
    recoverBuild,
    stopIfBlocked,
    current,
    maySave,
  ]);

  function renameApp() {
    const displayName = rename?.trim();
    if (!displayName || displayName === app.name || writing) return;
    setRename(null);
    void run(
      async () => {
        await source({ action: "localRename", id, displayName });
        updateLocalApp({ ...app, name: displayName }, url);
        syncTitle(displayName);
      },
      gt`Could not rename this app.`,
    );
  }

  function confirmChange(action: Exclude<Change, "localSave">) {
    switch (action) {
      case "localRemove":
        return requestConfirmDialog(
          app.saved
            ? gt`Remove ${{ name: app.name }} from My Apps? Its source files will stay on this computer.`
            : `${gt`Delete "${{ name: app.name }}"?`}\n${gt`The conversation stays with the thread. Files stay in their current folder.`}`,
          { variant: "destructive", confirmLabel: app.saved ? gt`Remove` : gt`Delete` },
        );
      case "localDiscard":
        return requestConfirmDialog(
          app.saved
            ? gt`Discard unsaved edits to ${{ name: app.name }} and restore the last saved version?`
            : gt`Discard this draft? Its source files will stay on this computer.`,
          { variant: "destructive", confirmLabel: gt`Discard` },
        );
      case "localRollback":
        return requestConfirmDialog(gt`Restore the previous version of ${{ name: app.name }}?`, {
          variant: "destructive",
          confirmLabel: gt`Restore`,
        });
    }
  }

  function change(action: Change) {
    return run(
      async () => {
        const discardDraft = !app.saved && (action === "localRemove" || action === "localDiscard");
        // A blocked preview cannot be opened. Snapshot its identity before confirmation,
        // and check the persisted chat even if a previous write lost its reply.
        const draftState = discardDraft
          ? await source({ action: "localDraftState", id })
          : undefined;
        const owner = draftState?.buildThread;
        if (action === "localSave") setCanSave(false);
        else if (!(await confirmChange(action))) return;
        if (discardDraft && owner) {
          const ref = parseScopedThreadKey(owner);
          const latest = ref && (await readBuildBeforeRemoval(ref));
          const active =
            latest &&
            (threadRuntimeIsActive(latest.runtime) ||
              threadRuntimeIsActive(ref && readThreadShell(ref)?.runtime));
          // A successful active-family lookup omits archived and deleted chats. RPC failures throw.
          if (
            !ref ||
            active ||
            (latest &&
              threadRef &&
              owner === scopedThreadKey(threadRef) &&
              latest.latestRun?.runId !== thread?.latestRun?.runId) ||
            liveTab(app.id)?.app !== app
          ) {
            toastManager.add({
              type: "warning",
              title: active
                ? gt({ context: "agent status" })`Running`
                : gt`Your edits changed. Review them again before discarding.`,
            });
            return;
          }
        }
        const attempt = ++generation.current;
        let changed = false;
        if (action === "localSave") {
          const result = await source({ action, id, reviewedUrl: preview }).catch((err) => {
            stopIfBlocked(err);
            return undefined;
          });
          if (!current(attempt)) return;
          if (result?.changed === undefined) {
            await recoverBuild(
              gt`Could not save this version. Preview your changes again.`,
              null,
              true,
            );
            return;
          }
          changed = result.changed;
        } else {
          const reviewedUrl =
            staged?.url || verified?.url || preview || url || (blocked && draftState?.reviewedUrl);
          await source({
            action: discardDraft ? "localRemove" : action,
            ...(discardDraft
              ? {
                  draftOnly: true,
                  ...(reviewedUrl ? { reviewedUrl } : {}),
                  ...(owner ? { buildThread: owner } : {}),
                }
              : {}),
            id,
          });
        }
        if (action === "localRemove" || (action === "localDiscard" && !app.saved)) {
          if (forgetLocalApp(app)) await router.navigate({ to: "/", search: {} });
          return;
        }
        if (action === "localDiscard" && app.saved && url) {
          // The saved document has not changed. Reloading it would discard in-app edits.
          setBlockedUpdate(false);
          withdrawVerifiedPreview();
          return;
        }
        const saved = await reopen();
        if (action === "localSave" && saved) {
          if (!app.saved) {
            toastManager.add({ type: "success", title: gt`Saved to My Apps` });
            void recordCommunityInstall(id).catch(() => {});
          }
          if (changed)
            void recordPositiveMoment(threadRef?.environmentId ?? readPrimaryEnvironmentId());
        }
      },
      action === "localSave"
        ? gt`Could not save this version. Preview your changes again.`
        : action === "localRollback"
          ? gt`Save or discard your changes before restoring the previous version.`
          : gt`Couldn’t finish this step. Try again or review your changes.`,
    );
  }

  const candidate = restricted ? "" : staged?.url || preview;
  const activeUrl = candidate || url;
  const activeCoi = staged
    ? staged.crossOriginIsolated
    : preview
      ? previewCoi
      : crossOriginIsolated;
  const activeDownloads = staged ? staged.downloads : preview ? previewDownloads : downloads;
  const showDraft = !app.saved && !!activeUrl;
  const viewingListing = !restricted && chatVisible && typeof appPublication === "object";
  const emptyReason = gt`Preview the app before capturing its screen.`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register live local app frame or truthful empty state for active-app capture.
  useLayoutEffect(() => {
    if (!visible || viewingListing) return;
    if (!activeUrl) {
      return registerAppCaptureTarget({
        key: "editor:" + app.id,
        appId: app.id,
        appName: app.name,
        kind: "unsupported",
        token: `${app.id}:empty`,
        unsupportedReason: emptyReason,
      });
    }
    if (activeCoi) {
      return registerAppCaptureTarget({
        key: "editor:" + app.id,
        appId: app.id,
        appName: app.name,
        kind: "app-tab",
        routeKind: "local",
        token: `${app.id}:${activeUrl}:${revision}`,
      });
    }
    return registerAppCaptureTarget({
      key: "editor:" + app.id,
      appId: app.id,
      appName: app.name,
      kind: "editor-frame",
      routeKind: "local",
      url: activeUrl,
      token: `${app.id}:${activeUrl}:${revision}`,
      getElement: () => frameRef.current,
    });
  }, [visible, app.id, app.name, activeUrl, activeCoi, revision, emptyReason, viewingListing]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fulfill one-shot user focus requests when this local app frame shows.
  useLayoutEffect(() => {
    const target = frameRef.current;
    if (!visible || viewingListing || !activeUrl || activeCoi) {
      if (target) cancelGuestFrameFocus(target);
      return;
    }
    fulfillGuestFrameFocus(app.id, target, "visible");
    return () => {
      if (target) cancelGuestFrameFocus(target);
    };
  }, [app.id, visible, viewingListing, activeUrl, activeCoi]);

  function bindChat(node: HTMLDivElement | null) {
    if (!node) return;
    const unregisterDelete = registerMenuAction(`launcher.deleteBuild.${app.id}`, () => {
      if (!busy && !writing && !app.saved && attached) void change("localRemove");
    });
    const unregisterChat = registerMenuAction(`launcher.localChat.${app.id}`, () => {
      if (!busy) void run(toggleChat, gt`Could not open the app workspace.`);
    });
    return () => {
      unregisterChat();
      unregisterDelete();
    };
  }
  function options(publishing?: ReactNode) {
    return (
      <AppOptionsMenu label={gt`App options`} busy={busy}>
        <MenuItem onClick={() => void run(toggleChat, gt`Could not open the app workspace.`)}>
          <PanelLeftIcon />
          {chatVisible ? gt`Hide chat` : gt`Edit with agent`}
        </MenuItem>
        {recovery.open && (
          <MenuItem onClick={recovery.open}>
            <PanelLeftIcon />
            {gt`Open repair chat`}
          </MenuItem>
        )}
        {!restricted && (!activeUrl || preview || chatVisible) && (
          <MenuItem disabled={writing} onClick={() => void inspect()}>
            <EyeIcon />
            {activeUrl ? gt`Refresh preview` : gt`Preview`}
          </MenuItem>
        )}
        {app.saved && preview && (
          <MenuItem disabled={writing || !canSave} onClick={() => void change("localSave")}>
            <SaveIcon />
            {gt`Save changes`}
          </MenuItem>
        )}
        {app.saved && (
          <MenuItem disabled={writing} onClick={() => setRename(app.name)}>
            <PencilIcon />
            {gt`Rename…`}
          </MenuItem>
        )}
        {publishing}
        {!showDraft && <MenuSeparator />}
        {!showDraft && (!app.saved || preview || chatVisible) && (
          <MenuItem disabled={writing} onClick={() => void change("localDiscard")}>
            <RotateCcwIcon />
            {app.saved ? gt`Discard unsaved edits…` : gt`Discard draft`}
          </MenuItem>
        )}
        {app.canRollback && !preview ? (
          <MenuItem disabled={writing} onClick={() => void change("localRollback")}>
            <RotateCcwIcon />
            {gt`Undo last save`}
          </MenuItem>
        ) : null}
        {app.saved ? (
          <MenuItem
            disabled={writing}
            onClick={() =>
              void run(
                async () => {
                  await source({ action: "localExport", id });
                },
                gt`Could not export this app. Choose another folder and try again.`,
              )
            }
          >
            <FolderOutputIcon />
            {gt`Export source folder…`}
          </MenuItem>
        ) : null}
        {app.saved ? (
          <MenuItem
            variant="destructive"
            disabled={writing}
            onClick={() => void change("localRemove")}
          >
            <Trash2Icon />
            {gt`Remove from My Apps`}
          </MenuItem>
        ) : null}
      </AppOptionsMenu>
    );
  }

  function frame(address: string, coi: boolean, allowDownloads: boolean, shown: boolean) {
    return coi ? (
      <LocalAppIsolatedView
        key={`${address}:${revision}`}
        id={id}
        url={address}
        visible={shown && visible && !viewingListing}
        hidden={!shown}
        onReady={shown && staged ? revealPreview : undefined}
        onFailure={(err) => {
          if (stopIfBlocked(err)) return;
          recordStarPromptFriction();
          setError(safeLocalError(err, gt`Could not open this app. Try again.`));
        }}
      />
    ) : (
      <iframe
        ref={shown ? frameRef : null}
        hidden={!shown}
        key={`${address}:${revision}`}
        title={app.name}
        data-launcher-app-frame={shown ? "" : undefined}
        data-editor-id={shown ? app.id : undefined}
        className="min-h-0 w-full flex-1 border-0"
        sandbox={
          allowDownloads
            ? "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
            : "allow-scripts allow-same-origin allow-forms allow-modals"
        }
        referrerPolicy="no-referrer"
        src={address}
        onLoad={(event) => {
          if (!shown) return;
          if (staged) revealPreview();
          fulfillGuestFrameFocus(app.id, event.currentTarget, "load");
        }}
      />
    );
  }

  if (blocked && (!app.saved || !url))
    return (
      <div
        role="alert"
        className="@container flex size-full flex-col items-center justify-center-safe gap-4 overflow-y-auto px-1 text-center wrap-anywhere scrollbar-gutter-both"
      >
        <EmptyHeader>
          <EmptyTitle className="max-w-full">{app.name}</EmptyTitle>
          <EmptyDescription>{gt`This version was blocked for safety and can’t run.`}</EmptyDescription>
        </EmptyHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button
          variant="outline"
          size="xs-multiline"
          className="max-w-full"
          disabled={busy || writing}
          onClick={() => void change("localRemove")}
        >
          <Trash2Icon className="hidden @xs:block" />
          {gt`Remove app`}
        </Button>
      </div>
    );

  // Keep the same browsing context under the listing, including unsaved in-app fields.
  return (
    <>
      <Dialog
        open={visible && rename !== null}
        onOpenChange={(open) => {
          if (!open) setRename(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Rename app`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              aria-label={gt`App name`}
              maxLength={100}
              value={rename ?? ""}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRename(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) renameApp();
              }}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRename(null)}>
              {gt`Cancel`}
            </Button>
            <Button
              disabled={busy || writing || !rename?.trim() || rename.trim() === app.name}
              onClick={renameApp}
            >
              {gt`Rename`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {viewingListing && (
        <AppListingPane
          key={appPublication.digest}
          id={id}
          preparing={writing || busy}
          close={() => {
            lastListing.current = null;
            takeAppPublication(app.id);
          }}
        />
      )}
      <div ref={bindChat} className={viewingListing ? "hidden" : "flex size-full min-w-0 flex-col"}>
        {visible &&
          !viewingListing &&
          actionsHost &&
          createPortal(
            app.saved && !preview && !restricted ? (
              <AppPublishing
                onPublish={canPublishApp(app) ? () => publish(true) : undefined}
                key={revision}
                id={id}
                disabled={busy || writing || !attached}
              >
                {options}
              </AppPublishing>
            ) : (
              <>
                {showDraft && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge variant="secondary">{gt`Draft`}</Badge>
                    <Button
                      size="compact"
                      variant="ghost-muted"
                      disabled={busy || writing}
                      onClick={() => void change("localDiscard")}
                    >
                      {gt`Discard`}
                    </Button>
                    <Button
                      size="compact"
                      disabled={busy || writing || !canSave || !preview}
                      onClick={() => void change("localSave")}
                    >
                      {gt`Keep`}
                    </Button>
                  </div>
                )}
                {options()}
              </>
            ),
            actionsHost,
          )}
        {restricted && (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b p-2 text-sm">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {blocked
                ? gt`This version was blocked for safety. Save or export your work before closing it.`
                : gt`This update was blocked for safety. You can keep using the saved version.`}
            </span>
            <Button
              size="sm-multiline"
              variant="outline"
              className="max-w-full wrap-anywhere"
              disabled={busy || writing}
              onClick={() => void change(blocked ? "localRemove" : "localDiscard")}
            >
              {blocked ? gt`Remove app` : gt`Discard update`}
            </Button>
          </div>
        )}
        {verified && !restricted && !checking && !writing && (
          <div className="@container flex flex-wrap items-center gap-2 border-b p-2 text-sm">
            <span className="hidden wrap-anywhere @xs:block">
              {gt`Changes to ${{ name: app.name }} are ready.`}
            </span>
            <Button
              size="sm-multiline"
              variant="outline"
              className="max-w-full"
              onClick={() => acceptPreview(verified)}
            >
              {gt`Review changes`}
            </Button>
          </div>
        )}
        {checking ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 border-b p-2 text-sm wrap-anywhere text-muted-foreground"
          >
            <T>Checking your changes…</T>
            {busy && recovery.open && (
              <Button
                size="sm-multiline"
                variant="outline"
                className="max-w-full"
                onClick={recovery.open}
              >
                {gt`Open repair chat`}
              </Button>
            )}
          </div>
        ) : error || (app.saved && !activeUrl) ? (
          <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
            {error || gt`Could not reopen this app. Try again from My Apps.`}
          </p>
        ) : null}
        {candidate && frame(candidate, activeCoi, activeDownloads, true)}
        {url && (!candidate || app.saved) && frame(url, crossOriginIsolated, downloads, !candidate)}
        {!activeUrl && (
          <div className="flex min-h-0 flex-1 overflow-y-auto">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <PanelsTopLeftIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`Your app preview`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Describe your app in chat. When the agent finishes, choose Preview to try it here.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        )}
      </div>
    </>
  );
}
