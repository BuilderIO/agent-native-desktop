import { AppPublishing, AppListingPane } from "./CommunityApps";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  EllipsisIcon,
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
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { readThreadShell, useQuietThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  closeEditor,
  forgetLocalApp,
  localAppUrl,
  liveTab,
  readLocalApps,
  revealBuiltApp,
  setEditor,
  toggleEditorChat,
  updateLocalApp,
  useLibrary,
  type LocalApp,
} from "./library";
import { source } from "./sourceClient";
import { useSourceChat } from "./useSourceChat";

type Change = "localSave" | "localDiscard" | "localRollback" | "localRemove";

export function LocalAppEditor({
  app,
  url,
  buildDraft,
  actionsHost,
  visible = true,
  chatVisible,
}: {
  app: LocalApp;
  url: string;
  buildDraft?: DraftId | undefined;
  actionsHost: HTMLDivElement | null;
  visible?: boolean;
  chatVisible: boolean;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const chat = useSourceChat();
  const router = useRouter();
  const target = useThreadRouteTarget();
  const { active, sideChat } = useLibrary();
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
  const [listing, showListing] = useState(false);
  const [preview, setPreview] = useState("");
  const [canSave, setCanSave] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = threadRuntimeIsActive(thread?.runtime);
  const id = app.localId;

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

  // A completed turn can be a question or a plan. Only a validated snapshot
  // from this draft's own promoted thread may open the preview.
  const buildRun =
    buildDraft &&
    chatVisible &&
    !writing &&
    target?.kind === "server" &&
    promoted?.threadId === target.threadRef.threadId &&
    promoted.environmentId === target.threadRef.environmentId &&
    !thread?.hasPendingApprovals &&
    !thread?.hasPendingUserInput &&
    thread?.latestRun?.status === "completed"
      ? thread.latestRun.runId
      : null;
  const requested = useRef<{ run: string; url: Promise<string> } | null>(null);
  const [ready, setReady] = useState<{ run: string; url: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Snapshot the local workspace once per settled build turn, even across route changes.
  useEffect(() => {
    if (!buildRun) return;
    let current = true;
    if (requested.current?.run !== buildRun)
      requested.current = { run: buildRun, url: localAppUrl("localPreview", id) };
    void requested.current.url.then(
      (url) => {
        if (current) setReady({ run: buildRun, url });
      },
      () => {}, // No index yet. The next completed turn can try again.
    );
    return () => {
      current = false;
    };
  }, [buildRun, id]);
  const staged = buildDraft && ready?.run === buildRun ? ready.url : "";
  function acceptPreview(nextUrl: string) {
    setPreview(nextUrl);
    setCanSave(true);
    if (app.saved) return;
    void readLocalApps().then(
      (apps) => {
        const draft = apps.find((item) => item.localId === id);
        if (!draft || draft.saved || draft.name === app.name || liveTab(app.id)?.app !== app)
          return;
        updateLocalApp(draft, url);
        syncTitle(draft.name);
      },
      () => {},
    );
  }
  function revealPreview() {
    if (!buildDraft || !staged || !revealBuiltApp(app.id, buildDraft)) return;
    acceptPreview(staged);
  }

  const lastListing = useRef<{ id: string; stamp: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check listing metadata when a local source turn settles, without reading app content.
  useEffect(() => {
    if (!visible || !app.saved || !chatVisible || writing) return;
    let live = true;
    void source({ action: "communityStamp", id }).then(
      ({ proposalStamp }) => {
        if (!live || proposalStamp === undefined) return;
        const previous = lastListing.current;
        lastListing.current = { id, stamp: proposalStamp };
        if (previous?.id === id && proposalStamp && previous.stamp !== proposalStamp)
          showListing(true);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id, visible, app.saved, chatVisible, writing]);

  async function run(work: () => Promise<void>, failure: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch {
      setError(failure);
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
        setError(gt("Could not open the app workspace."));
        return;
      }
      setDraft(await chat(workspace, ""));
    }
    setEditor(app.id, true);
  }

  function inspect() {
    return run(
      async () => {
        setCanSave(false);
        acceptPreview(await localAppUrl("localPreview", id));
      },
      preview
        ? gt("Could not build this preview. Check your changes with your agent and try again.")
        : gt("Could not preview this app. Ask the agent to check public/index.html and try again."),
    );
  }

  async function reopen() {
    // The change is committed even if fetching the saved frame fails. Never offer to save it again.
    const refreshed = await Promise.all([localAppUrl("localOpen", id), readLocalApps()]).catch(
      () => null,
    );
    const saved = refreshed?.[1].find((item) => item.localId === id);
    if (!refreshed || !saved?.saved) {
      closeEditor(app.id, gt("Could not reopen this app. Try again from My Apps."));
      if (chatVisible) await router.navigate({ to: "/", search: {} });
      return;
    }
    updateLocalApp(saved, refreshed[0]);
    syncTitle(saved.name);
    setPreview("");
    setRevision((value) => value + 1);
    return saved;
  }

  // Like built-in apps, a saved app keeps what an auto-mode turn wrote: build it, save it
  // and reload only when the version changed. Stricter modes keep Preview and Save manual.
  const autoSave =
    !buildDraft &&
    app.saved &&
    (thread?.runtimeMode === "auto" || thread?.runtimeMode === "full-access");
  const settledRun =
    !writing &&
    !thread?.hasPendingApprovals &&
    !thread?.hasPendingUserInput &&
    thread?.latestRun?.status === "completed"
      ? thread.latestRun.runId
      : null;
  const wrote = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep a saved app in step with a source turn that ran while it was open.
  useEffect(() => {
    if (writing) {
      wrote.current = true;
      return;
    }
    if (!settledRun || !wrote.current) return;
    wrote.current = false;
    if (!autoSave) return;
    const failure = gt(
      "Could not build this preview. Check your changes with your agent and try again.",
    );
    void localAppUrl("localPreview", id)
      .then((reviewedUrl) => source({ action: "localSave", id, reviewedUrl }))
      .then(
        ({ changed }) => (changed ? reopen() : undefined),
        () => setError(failure),
      );
  }, [writing, settledRun, autoSave, id, gt, reopen]);

  function renameApp() {
    const displayName = rename?.trim();
    if (!displayName || displayName === app.name || writing) return;
    setRename(null);
    void run(async () => {
      await source({ action: "localRename", id, displayName });
      updateLocalApp({ ...app, name: displayName }, url);
      syncTitle(displayName);
    }, gt("Could not rename this app."));
  }

  function confirmChange(action: Exclude<Change, "localSave">) {
    switch (action) {
      case "localRemove":
        return requestConfirmDialog(
          gt("Remove {name} from My Apps? Its source files will stay on this computer.", {
            name: app.name,
          }),
          { variant: "destructive", confirmLabel: gt("Remove") },
        );
      case "localDiscard":
        return requestConfirmDialog(
          app.saved
            ? gt("Discard unsaved edits to {name} and restore the last saved version?", {
                name: app.name,
              })
            : gt("Discard this draft? Its source files will stay on this computer."),
          { variant: "destructive", confirmLabel: gt("Discard") },
        );
      case "localRollback":
        return requestConfirmDialog(
          gt("Restore the previous version of {name}?", { name: app.name }),
          { variant: "destructive", confirmLabel: gt("Restore") },
        );
    }
  }

  function change(action: Change) {
    return run(
      async () => {
        if (action === "localSave") setCanSave(false);
        else if (!(await confirmChange(action))) return;
        await source(
          action === "localSave"
            ? { action, id, reviewedUrl: preview }
            : { action: action === "localDiscard" && !app.saved ? "localRemove" : action, id },
        );
        if (action === "localRemove" || (action === "localDiscard" && !app.saved)) {
          if (forgetLocalApp(app)) await router.navigate({ to: "/", search: {} });
          return;
        }
        const saved = await reopen();
        if (action === "localSave" && saved && !app.saved)
          toastManager.add({ type: "success", title: gt("Saved to My Apps") });
      },
      action === "localSave"
        ? gt("Could not save this version. Preview your changes again.")
        : action === "localRollback"
          ? gt("Save or discard your changes before restoring the previous version.")
          : gt("Couldn’t finish this step. Try again or review your changes."),
    );
  }

  const activeUrl = staged || preview || url;
  const showDraft = !app.saved && !!activeUrl;
  const viewingListing = listing && chatVisible && !writing;
  const emptyReason = gt("Preview the app before capturing its screen.");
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
  }, [visible, app.id, app.name, activeUrl, revision, emptyReason, viewingListing]);

  function bindChat(node: HTMLDivElement | null) {
    if (!node) return;
    return registerMenuAction(`launcher.localChat.${app.id}`, () => {
      if (!busy) void run(toggleChat, gt("Could not open the app workspace."));
    });
  }
  function options(publishing?: ReactNode) {
    return (
      <Menu>
        <MenuTrigger
          disabled={busy}
          render={<Button size="icon-sm" variant="ghost" aria-label={gt("App options")} />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          <MenuItem onClick={() => void run(toggleChat, gt("Could not open the app workspace."))}>
            <PanelLeftIcon />
            {chatVisible ? gt("Hide chat") : gt("Edit with agent")}
          </MenuItem>
          {(!activeUrl || preview || chatVisible) && (
            <MenuItem disabled={writing} onClick={() => void inspect()}>
              <EyeIcon />
              {activeUrl ? gt("Refresh preview") : gt("Preview")}
            </MenuItem>
          )}
          {app.saved && preview && (
            <MenuItem disabled={writing || !canSave} onClick={() => void change("localSave")}>
              <SaveIcon />
              {gt("Save changes")}
            </MenuItem>
          )}
          {app.saved && (
            <MenuItem disabled={writing} onClick={() => setRename(app.name)}>
              <PencilIcon />
              {gt("Rename…")}
            </MenuItem>
          )}
          {publishing}
          {!showDraft && <MenuSeparator />}
          {!showDraft && (!app.saved || preview || chatVisible) && (
            <MenuItem disabled={writing} onClick={() => void change("localDiscard")}>
              <RotateCcwIcon />
              {app.saved ? gt("Discard unsaved edits…") : gt("Discard draft")}
            </MenuItem>
          )}
          {app.canRollback && !preview ? (
            <MenuItem disabled={writing} onClick={() => void change("localRollback")}>
              <RotateCcwIcon />
              {gt("Undo last save")}
            </MenuItem>
          ) : null}
          {app.saved ? (
            <MenuItem
              disabled={writing}
              onClick={() =>
                void run(async () => {
                  await source({ action: "localExport", id });
                }, gt("Could not export this app. Choose another folder and try again."))
              }
            >
              <FolderOutputIcon />
              {gt("Export source folder…")}
            </MenuItem>
          ) : null}
          {app.saved ? (
            <MenuItem
              variant="destructive"
              disabled={writing}
              onClick={() => void change("localRemove")}
            >
              <Trash2Icon />
              {gt("Remove from My Apps")}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    );
  }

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
            <DialogTitle>{gt("Rename app")}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Input
              aria-label={gt("App name")}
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
              {gt("Cancel")}
            </Button>
            <Button
              disabled={busy || writing || !rename?.trim() || rename.trim() === app.name}
              onClick={renameApp}
            >
              {gt("Rename")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {viewingListing && <AppListingPane id={id} close={() => showListing(false)} />}
      <div ref={bindChat} className={viewingListing ? "hidden" : "flex size-full min-w-0 flex-col"}>
        {visible &&
          !viewingListing &&
          actionsHost &&
          createPortal(
            app.saved && !preview ? (
              <AppPublishing
                onPublish={() =>
                  void run(async () => {
                    if (!chatVisible) await toggleChat();
                    showListing(true);
                  }, gt("Could not open the app workspace."))
                }
                key={revision}
                id={id}
                disabled={busy || writing}
              >
                {options}
              </AppPublishing>
            ) : (
              <>
                {showDraft && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge variant="secondary">{gt("Draft")}</Badge>
                    <Button
                      size="compact"
                      variant="ghost-muted"
                      disabled={busy || writing}
                      onClick={() => void change("localDiscard")}
                    >
                      {gt("Discard")}
                    </Button>
                    <Button
                      size="compact"
                      disabled={busy || writing || !canSave || !preview}
                      onClick={() => void change("localSave")}
                    >
                      {gt("Keep")}
                    </Button>
                  </div>
                )}
                {options()}
              </>
            ),
            actionsHost,
          )}
        {error || (app.saved && !activeUrl) ? (
          <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
            {error || gt("Could not reopen this app. Try again from My Apps.")}
          </p>
        ) : null}
        {activeUrl ? (
          <iframe
            ref={frameRef}
            key={revision}
            title={app.name}
            data-launcher-app-frame=""
            className="min-h-0 w-full flex-1 border-0"
            // oxlint-disable-next-line react/iframe-missing-sandbox -- Desktop serves each local app and each preview on a separate isolated origin.
            sandbox="allow-scripts allow-same-origin allow-forms"
            referrerPolicy="no-referrer"
            src={activeUrl}
            onLoad={staged ? revealPreview : undefined}
          />
        ) : (
          <div className="flex min-h-0 flex-1 overflow-y-auto">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <PanelsTopLeftIcon />
                </EmptyMedia>
                <EmptyTitle>{gt("Your app preview")}</EmptyTitle>
                <EmptyDescription>
                  {gt(
                    "Describe your app in chat. When the agent finishes, choose Preview to try it here.",
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        )}
      </div>
    </>
  );
}
