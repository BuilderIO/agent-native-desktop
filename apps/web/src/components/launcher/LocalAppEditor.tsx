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
  PanelsTopLeftIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useQuietThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  closeEditor,
  forgetLocalApp,
  localAppUrl,
  readLocalApps,
  setEditor,
  updateLocalApp,
  type LocalApp,
} from "./library";
import { source } from "./sourceClient";
import { useSourceChat } from "./useSourceChat";

type Change = "localSave" | "localDiscard" | "localRollback" | "localRemove";

export function LocalAppEditor({
  app,
  url,
  visible = true,
  chatVisible,
}: {
  app: LocalApp;
  url: string;
  visible?: boolean;
  chatVisible: boolean;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const chat = useSourceChat();
  const router = useRouter();
  const target = useThreadRouteTarget();
  const [draft, setDraft] = useState(
    chatVisible && target?.kind === "draft" ? target.draftId : null,
  );
  const promoted = useComposerDraftStore((store) =>
    draft
      ? (store.getPromotedDraftRedirect(draft) ?? store.getDraftSession(draft)?.promotedTo ?? null)
      : null,
  );
  const thread = useQuietThreadShell(
    chatVisible && target?.kind === "server" ? target.threadRef : promoted,
  );
  const [listing, showListing] = useState(false);
  const [preview, setPreview] = useState("");
  const [canSave, setCanSave] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = threadRuntimeIsActive(thread?.runtime);
  const id = app.localId;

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
    if (chatVisible) {
      setEditor(app.id);
      await router.navigate({ to: "/", search: {} });
      return;
    }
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
        setPreview(await localAppUrl("localPreview", id));
        setCanSave(true);
      },
      preview
        ? gt("Could not build this preview. Check your changes with your agent and try again.")
        : gt("Could not preview this app. Ask the agent to check public/index.html and try again."),
    );
  }

  function change(action: Change) {
    const question =
      action === "localRemove"
        ? gt("Remove {name} from My Apps? Its source files will stay on this computer.", {
            name: app.name,
          })
        : action === "localDiscard"
          ? app.saved
            ? gt("Discard changes and restore the saved app?")
            : gt("Discard this draft? Its source files will stay on this computer.")
          : action === "localRollback"
            ? gt("Restore the previous version of {name}?", { name: app.name })
            : null;
    return run(
      async () => {
        if (question && !(await requestConfirmDialog(question, { variant: "destructive" }))) return;
        if (action === "localSave") setCanSave(false);
        await source(
          action === "localSave"
            ? { action, id, reviewedUrl: preview }
            : { action: action === "localDiscard" && !app.saved ? "localRemove" : action, id },
        );
        if (action === "localRemove" || (action === "localDiscard" && !app.saved)) {
          if (forgetLocalApp(app)) await router.navigate({ to: "/", search: {} });
          return;
        }
        // The change is committed even if fetching the saved frame fails. Never offer to save it again.
        const refreshed = await Promise.all([localAppUrl("localOpen", id), readLocalApps()]).catch(
          () => null,
        );
        const saved = refreshed?.[1].find((item) => item.localId === id);
        if (!refreshed || !saved) {
          closeEditor(app.id, gt("Could not reopen this app. Try again from My Apps."));
          if (chatVisible) await router.navigate({ to: "/", search: {} });
          return;
        }
        updateLocalApp(saved, refreshed[0]);
        setPreview("");
        setRevision((value) => value + 1);
      },
      action === "localSave"
        ? gt("Could not save this version. Preview your changes again.")
        : action === "localRollback"
          ? gt("Save or discard your changes before restoring the previous version.")
          : gt("Couldn’t finish this step. Try again or review your changes."),
    );
  }

  const activeUrl = preview || url;
  const emptyReason = gt("Preview the app before capturing its screen.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register live local app frame or truthful empty state for active-app capture.
  useLayoutEffect(() => {
    if (!visible || (listing && chatVisible)) return;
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
  }, [visible, app.id, app.name, activeUrl, revision, emptyReason, listing, chatVisible]);

  function bindChat(node: HTMLDivElement | null) {
    if (!node) return;
    return registerMenuAction(`launcher.localChat.${app.id}`, () => {
      if (!busy) void run(toggleChat, gt("Could not open the app workspace."));
    });
  }
  if (listing && chatVisible && !writing)
    return <AppListingPane id={id} close={() => showListing(false)} />;
  return (
    <div ref={bindChat} className="flex size-full min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void run(toggleChat, gt("Could not open the app workspace."))}
        >
          <PanelLeftIcon />
          {chatVisible ? gt("Hide chat") : gt("Edit with agent")}
        </Button>
        <span role="status" className="flex-1 text-xs text-muted-foreground">
          {writing
            ? gt("Working…")
            : preview
              ? gt("Unsaved preview")
              : app.saved
                ? url
                  ? gt("Saved version")
                  : gt("Could not reopen this app. Try again from My Apps.")
                : null}
        </span>
        <Button
          size="sm"
          variant={preview || app.saved ? "outline" : "default"}
          disabled={busy || writing}
          onClick={() => void inspect()}
        >
          <EyeIcon />
          {preview ? gt("Refresh preview") : gt("Preview")}
        </Button>
        {preview ? (
          <Button
            size="sm"
            disabled={busy || writing || !canSave}
            onClick={() => void change("localSave")}
          >
            {app.saved ? gt("Save changes") : gt("Keep in My Apps")}
          </Button>
        ) : null}
        {app.saved && !preview ? (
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
          />
        ) : null}
        <Menu>
          <MenuTrigger
            disabled={busy}
            render={<Button size="icon-sm" variant="ghost" aria-label={gt("App options")} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem disabled={writing} onClick={() => void change("localDiscard")}>
              <RotateCcwIcon />
              {app.saved ? gt("Discard changes") : gt("Discard draft")}
            </MenuItem>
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
                {gt("Export to folder…")}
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
      </div>
      {error ? (
        <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {preview || url ? (
        <iframe
          ref={frameRef}
          key={revision}
          title={app.name}
          className="min-h-0 w-full flex-1 border-0"
          // oxlint-disable-next-line react/iframe-missing-sandbox -- Desktop serves each local app and each preview on a separate isolated origin.
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          src={preview || url}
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
  );
}
