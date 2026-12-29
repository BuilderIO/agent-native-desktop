import { closeWorkspaceAppTab, shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { forgetThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  hasMacTools,
  installedModFlags,
  isLocalApp,
  liveTab,
  opensWebsite,
  removeEditor,
  removalReceipt,
  setWorkspaceInstalled,
  t3App,
  watchesBeforeUnload,
} from "./library";
import type { MouseEvent as ReactMouseEvent } from "react";
import { FLUSH_EDITORS_EVENT, protectedEditors } from "@agent-native/shell/unsavedEditors";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { msg, part, plural, type GT } from "gt-react";
import { m } from "~/i18n/messages";
import { uninstallQuitMessage } from "./launcherError";
import { toastManager } from "../ui/toast";
import { confirmDesktopAction } from "../desktopUpdate.toast";
import { freezeFrames } from "./editionFreeze";
import { enabledEditorModNames } from "./EditorRecommendations";
import { hasLocalWebMods } from "./LocalWebMods";
import { isExternalNativeApp, nativeExternalStatus } from "./nativeExternalClient";
import { hasSource, source } from "./sourceClient";
import { removeWithRecovery, type RemovalStatus } from "./removalRecovery";
import { forgetAppGets, hasPendingGets } from "./reviewedGetQueue";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";

export function canUninstall(app: ArtcraftApp, installed: boolean) {
  return installed && !isLocalApp(app);
}

async function unsavedWork(id: string): Promise<"known" | "unknown" | undefined> {
  if (hasSource && watchesBeforeUnload(id) && liveTab(id)) {
    const reply = await source({ action: "checkUnsaved", id }).catch(() => null);
    if (reply?.unsaved !== false) return reply?.unsaved ? "known" : "unknown";
  }
  const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-editor-id]")].filter(
    ({ dataset }) =>
      dataset.editorId === id ||
      (id === "photocraft" && dataset.editorId?.startsWith("photo-copy-")),
  );
  if (!frames.length) return undefined;
  const pending: Promise<boolean>[] = [];
  window.dispatchEvent(new CustomEvent(FLUSH_EDITORS_EVENT, { detail: { pending } }));
  const replies = await Promise.allSettled(pending);
  const synced = replies.every((reply) => reply.status === "fulfilled" && reply.value);
  if (frames.some((frame) => !frame.isConnected)) return "unknown";
  const found = protectedEditors({
    synced,
    frames: frames.map(({ dataset }) => ({
      id: dataset.editorId,
      unsaved: dataset.unsavedChanges ?? null,
      synced: dataset.unsavedSync && dataset.unsavedSync === "ok",
    })),
  });
  if (found?.some((editor) => editor.known)) return "known";
  return found?.length === 0 ? undefined : "unknown";
}

function unsavedMessage(state: "known" | "unknown", name: string) {
  return state === "known"
    ? m(msg`You have unsaved changes in ${{ name }}. Save them before uninstalling.`)
    : m(
        msg`Desktop couldn't check ${{ name }} for unsaved changes. Uninstalling may discard them.`,
      );
}

function keepUnsaved(state: "known" | "unknown", name: string) {
  toastManager.add({
    type: "warning",
    title: m(msg("Unsaved changes")),
    description: unsavedMessage(state, name),
  });
  return "declined" as const;
}

type Details = {
  macMail?: boolean;
  names: string[] | undefined;
  ids?: string[] | undefined;
  unsaved?: boolean | undefined;
  /** The person agreed to uninstall although the editor could not be checked. */
  unchecked?: boolean;
};

async function uninstallDetails(app: ArtcraftApp): Promise<Details | undefined> {
  const { id } = app;
  if (hasLocalWebMods(id)) {
    const [mods, edits] = await Promise.all([
      source({ action: "localWebMods", id }).catch(() => null),
      source({ action: "localWebEditStatus", id }).catch(() => null),
    ]);
    return {
      ids: mods?.localWebMods?.filter((mod) => mod.enabled).map((mod) => mod.id),
      names: mods?.localWebMods?.filter((mod) => mod.enabled).map((mod) => mod.name),
      unsaved: edits?.localWebEdit?.changed,
    };
  }
  if (isExternalNativeApp(app)) {
    const status = await nativeExternalStatus(app.id);
    const enabled = status.mods.filter((mod) => mod.enabled);
    return { names: enabled.map((mod) => mod.name), ids: enabled.map((mod) => mod.id) };
  }
  if (id === "appflowy" || id === "dbeaver") {
    const [status, edits] = await Promise.all([
      source({ action: id === "appflowy" ? "appflowyStatus" : "dbeaverStatus" }).catch(() => null),
      source({ action: id === "appflowy" ? "appflowySourceStatus" : "dbeaverSourceStatus" }).catch(
        () => null,
      ),
    ]);
    const enabled = (status?.appflowy ?? status?.dbeaver)?.assistantEnabled;
    const name =
      id === "appflowy"
        ? m(msg("Ask an assistant about selected text"))
        : m(msg("Ask an assistant about SQL"));
    return {
      names:
        enabled === undefined
          ? undefined
          : [
              ...(enabled ? [name] : []),
              ...(status?.appflowy?.mentionsEnabled ? [m(msg("Agent mentions"))] : []),
              ...(status?.appflowy?.markdownEnabled ? [m(msg("Export Markdown"))] : []),
              ...(status?.dbeaver?.mermaidEnabled ? [m(msg("Copy Mermaid"))] : []),
              ...(status?.dbeaver?.compareEnabled ? [m(msg("Compare results"))] : []),
              ...(status?.dbeaver?.studioEnabled ? [m(msg("Query studio"))] : []),
            ],
      unsaved: (edits?.appflowySource ?? edits?.dbeaverSource)?.changed,
    };
  }
  if (id === "mailspring") {
    const { mailspring } = await source({ action: "mailspringStatus" });
    return {
      names:
        mailspring &&
        typeof mailspring.modEnabled === "boolean" &&
        typeof mailspring.smartFollowupsEnabled === "boolean"
          ? [
              ...(mailspring.modEnabled ? [m(msg("Keyboard palette"))] : []),
              ...(mailspring.smartFollowupsEnabled ? [m(msg("Follow-up nudges"))] : []),
              ...(mailspring.splitInboxEnabled ? [m(msg("Split inbox"))] : []),
              ...(mailspring.checkRecipientsEnabled ? [m(msg("Check recipients"))] : []),
              ...(mailspring.agentsEnabled ? [m(msg("Read-only mail assistant"))] : []),
            ]
          : undefined,
      unsaved: mailspring?.sourceChanged,
    };
  }
  if (!isSourceEditableEditor(id)) return undefined;
  const [catalog, editor] = await Promise.all([
    source({ action: "reviewedList" }).catch(() => null),
    source({ action: "editorStatus", id }).catch(() => null),
  ]);
  const status = catalog?.reviewedStatus;
  const items = status?.items?.filter((item) => item.appId === id);
  return {
    ...(id === "mailcraft" && { macMail: editor?.mailcraftHasMail !== false }),
    ids: items?.filter((item) => item.installed).map((item) => item.id),
    names:
      !status?.error &&
      !status?.loading &&
      // GenOffice has no mods, so an empty list is a complete answer for it.
      (items?.length || (id === "genoffice" && items)) &&
      items.every((item) => typeof item.installed === "boolean")
        ? items.filter((item) => item.installed).map((item) => item.name)
        : undefined,
    unsaved: editor?.dirty || editor?.preview || editor?.previewing || editor?.unsaved,
  };
}

const uninstalling = new Set<string>();

export async function uninstallApp(
  app: ArtcraftApp | ShellAppEntry,
  currentChat?: () => boolean,
): Promise<RemovalStatus> {
  if (currentChat && "appId" in app) return "unavailable";
  const key = "appId" in app ? `workspace:${shellAppKey(app)}` : app.id;
  if (uninstalling.has(key)) return "busy";
  uninstalling.add(key);
  try {
    return await confirmUninstall(app, currentChat);
  } finally {
    uninstalling.delete(key);
  }
}

async function confirmUninstall(
  app: ArtcraftApp | ShellAppEntry,
  currentChat?: () => boolean,
): Promise<RemovalStatus> {
  const receipt = "appId" in app ? undefined : removalReceipt(app.id);
  async function uninstallEditor(target: ArtcraftApp, approved?: Details) {
    const appId = target.id;
    const attached = approved?.ids ?? approved?.names;
    // Keep the error local to this request while recovery checks for a connected agent.
    let failure = m(msg("Could not remove this app."));
    const remove = async (signal?: AbortSignal): Promise<RemovalStatus> => {
      if (!receipt || removalReceipt(appId) !== receipt || signal?.aborted) return "declined";
      if (hasPendingGets(appId)) return "busy";
      const current = await uninstallDetails(target);
      // Never delete Mac mail after a browser-only confirmation if the install changed
      // or its status could not be verified.
      if (
        appId === "mailcraft" &&
        hasMacTools &&
        approved?.macMail === false &&
        current?.macMail !== false
      )
        return "declined";
      // A clean answer stays true only while the editor takes no more input.
      using _still = { [Symbol.dispose]: freezeFrames(appId) };
      const unsaved = current?.unsaved ? "known" : await unsavedWork(appId);
      if (unsaved === "known" || (unsaved && !approved?.unchecked))
        return keepUnsaved(unsaved, target.name);
      const mods = current?.ids ?? current?.names;
      if (mods?.some((id) => !attached?.includes(id)) || (attached?.length && !mods))
        return "declined";
      if (
        signal?.aborted ||
        (currentChat && !currentChat()) ||
        removalReceipt(appId) !== receipt ||
        hasPendingGets(appId)
      )
        return "declined";
      const verify = attached?.length
        ? async () => (await uninstallDetails(target))?.names?.length === 0
        : undefined;
      const removed = await removeEditor(target, verify, (message) => {
        failure = message;
      });
      if (removed === "busy") {
        toastManager.add({ type: "error", title: uninstallQuitMessage(target) });
        return "busy";
      }
      if (!removed || removalReceipt(appId)) return "failed";
      forgetAppGets(appId);
      return "ok";
    };
    // A chat request already has an agent. Only a failed menu action needs a recovery chat.
    if (currentChat) return remove().catch(() => "failed" as const);
    const outcome = await removeWithRecovery({ appId }, remove);
    if (outcome === "failed" || outcome === "unavailable") {
      toastManager.add({ type: "error", title: failure });
    }
    return outcome;
  }

  if ("appId" in app || opensWebsite(app) || app.id === t3App.id) {
    const confirmed = await confirmDesktopAction({
      title: m(msg`Uninstall ${{ name: "appId" in app ? workspaceAppName(app) : app.name }}?`),
      description: m(msg("This removes the app from this device. Your data and chats are kept.")),
      confirm: m(msg("Uninstall")),
    });
    if (!confirmed) return "declined";
    if (!("appId" in app)) return uninstallEditor(app);
    if (!(await closeWorkspaceAppTab(app)) || !setWorkspaceInstalled(app, false)) return "failed";
    for (const owner of useLauncherThreads.getState().keys()) {
      forgetThreadTab(owner, `workspace:${shellAppKey(app)}`);
    }
    return "ok";
  }
  const [details, dirty] = await Promise.all([
    uninstallDetails(app).catch(() => undefined),
    unsavedWork(app.id),
  ]);
  if (currentChat && !currentChat()) return "declined";
  const unsaved = details?.unsaved || (isLocalApp(app) && !app.saved) ? "known" : dirty;
  if (unsaved === "known") return keepUnsaved(unsaved, app.name);
  const names = details?.names?.every((name) => name?.trim())
    ? [...enabledEditorModNames(app.id, installedModFlags(app.id)), ...details.names]
    : undefined;
  const confirmed = await confirmDesktopAction({
    title: m(msg`Uninstall ${{ name: app.name }}?`),
    description:
      app.id === "handy"
        ? m(
            msg(
              "This removes Handy and its mods. Your history, settings, models and chats stay on this Mac. To remove Handy from Login Items, turn off Launch on Startup in Handy’s Advanced settings first.",
            ),
          )
        : app.id === "affine"
          ? m(
              msg(
                "This removes AFFiNE and its mods. Your docs and chats stay on this computer, and your docs return if you get AFFiNE again.",
              ),
            )
          : app.id === "openwhispr"
            ? m(
                msg(
                  "OpenWhispr and its tools will be removed. Your notes, settings and models stay on this Mac.",
                ),
              )
            : app.id === "mailcraft"
              ? [
                  m(
                    msg(
                      "This removes MailCraft and its mods. Your browser mailbox and chats stay.",
                    ),
                  ),
                  ...(hasMacTools && details?.macMail !== false
                    ? [
                        m(
                          msg(
                            "All mail stored by MailCraft for Mac is deleted, including imported copies. Mail on the server and saved passwords in Keychain stay.",
                          ),
                        ),
                      ]
                    : []),
                ].join(" ")
              : m(
                  msg(
                    "This removes the app, its local files and installed mods. Your chats stay in Recent. Projects and documents stay where you saved them.",
                  ),
                ),
    warning: unsaved
      ? unsavedMessage(unsaved, app.name)
      : liveTab(app.id)
        ? m(msg("Save any unsaved changes before uninstalling."))
        : undefined,
    summary: names
      ? m(
          msg`${plural({ count: names.length }, { one: part`${{ count: names.length }} installed mod`, other: part`${{ count: names.length }} installed mods` })}`,
        )
      : m(msg("Could not check your installed mods.")),
    items: names,
    confirm: m(msg("Uninstall")),
  });
  return confirmed
    ? uninstallEditor(app, { names: undefined, ...details, unchecked: !!unsaved })
    : "declined";
}

export async function showAppMenu(
  event: Pick<ReactMouseEvent, "clientX" | "clientY" | "type" | "button" | "detail">,
  gt: GT,
  actions: {
    open: () => void;
    sync?: { restore: boolean; run: () => void } | undefined;
    removeFromAccount?: (() => void) | undefined;
    publish?: (() => void) | undefined;
    copyLink?: (() => void) | undefined;
    uninstall?: (() => Promise<RemovalStatus>) | undefined;
  },
) {
  const api = readLocalApi();
  if (!api) return;
  const choice = await api.contextMenu.show(
    [
      { id: "open", label: actions.removeFromAccount ? gt`Restore from account…` : gt`Open` },
      ...(actions.removeFromAccount
        ? [{ id: "remove-account", label: gt`Remove from account…` }]
        : []),
      ...(actions.sync
        ? [
            {
              id: "sync",
              label: actions.sync.restore ? gt`Restore from account…` : gt`Sync across devices…`,
            },
          ]
        : []),
      ...(actions.publish ? [{ id: "publish", label: gt`Publish app` }] : []),
      ...(actions.copyLink ? [{ id: "copy", label: gt`Copy link` }] : []),
      ...(actions.uninstall
        ? [{ id: "uninstall", label: gt`Uninstall...`, destructive: true, separatorBefore: true }]
        : []),
    ],
    { x: event.clientX, y: event.clientY },
    contextMenuSourceOf(event),
  );
  if (choice === "open") actions.open();
  else if (choice === "remove-account") actions.removeFromAccount?.();
  else if (choice === "sync") actions.sync?.run();
  else if (choice === "publish") actions.publish?.();
  else if (choice === "copy") actions.copyLink?.();
  else if (choice === "uninstall") await actions.uninstall?.();
}
