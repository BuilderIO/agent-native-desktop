import { closeWorkspaceAppTab, shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { forgetThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  isLocalApp,
  liveTab,
  opensWebsite,
  removeEditor,
  setWorkspaceInstalled,
  t3App,
} from "./library";
import type { MouseEvent as ReactMouseEvent } from "react";
import { FLUSH_EDITORS_EVENT } from "@agent-native/shell/unsavedEditors";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import type { useGT } from "gt-react";
import { confirmDesktopAction } from "../desktopUpdate.toast";
import { hasLocalWebMods } from "./LocalWebMods";
import { isExternalNativeApp, nativeExternalStatus } from "./nativeExternalClient";
import { source } from "./sourceClient";
import { forgetAppGets } from "./reviewedGetQueue";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";

export function canUninstall(app: ArtcraftApp, installed: boolean) {
  return installed && !isLocalApp(app);
}

async function unsavedEditor(id: string) {
  const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-editor-id]")].filter(
    ({ dataset }) =>
      dataset.editorId === id ||
      (id === "photocraft" && dataset.editorId?.startsWith("photo-copy-")),
  );
  if (!frames.length) return false;
  const pending: Promise<boolean>[] = [];
  window.dispatchEvent(new CustomEvent(FLUSH_EDITORS_EVENT, { detail: { pending } }));
  await Promise.allSettled(pending);
  return frames.some((frame) => frame.dataset.unsavedChanges === "true");
}

async function uninstallDetails(app: ArtcraftApp, gt: ReturnType<typeof useGT>) {
  const { id } = app;
  if (hasLocalWebMods(id)) {
    const [mods, edits] = await Promise.all([
      source({ action: "localWebMods", id }).catch(() => null),
      source({ action: "localWebEditStatus", id }).catch(() => null),
    ]);
    return {
      names: mods?.localWebMods?.filter((mod) => mod.enabled).map((mod) => mod.name),
      unsaved: edits?.localWebEdit?.changed,
    };
  }
  if (isExternalNativeApp(app)) {
    const status = await nativeExternalStatus(app.id);
    return { names: status.mods.filter((mod) => mod.enabled).map((mod) => mod.name) };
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
        ? gt("Ask an assistant about selected text")
        : gt("Ask an assistant about SQL");
    return {
      names:
        enabled === undefined
          ? undefined
          : [
              ...(enabled ? [name] : []),
              ...(status?.appflowy?.mentionsEnabled ? [gt("Agent mentions")] : []),
              ...(status?.appflowy?.markdownEnabled ? [gt("Export Markdown")] : []),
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
              ...(mailspring.modEnabled ? [gt("Keyboard palette")] : []),
              ...(mailspring.smartFollowupsEnabled ? [gt("Follow-up nudges")] : []),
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
    names:
      !status?.error &&
      !status?.loading &&
      items?.length &&
      items.every((item) => typeof item.installed === "boolean")
        ? items.filter((item) => item.installed).map((item) => item.name)
        : undefined,
    unsaved: editor?.dirty || editor?.preview || editor?.previewing || editor?.unsaved,
  };
}

async function uninstallEditor(app: ArtcraftApp) {
  if (await removeEditor(app)) forgetAppGets(app.id);
}

export async function uninstallApp(app: ArtcraftApp | ShellAppEntry, gt: ReturnType<typeof useGT>) {
  if ("appId" in app || opensWebsite(app) || app.id === t3App.id) {
    const confirmed = await confirmDesktopAction({
      title: gt("Uninstall {name}?", { name: "appId" in app ? workspaceAppName(app) : app.name }),
      description: gt("This removes the app from this device. Your data and chats are kept."),
      confirm: gt("Uninstall"),
    });
    if (!confirmed) return;
    if (!("appId" in app)) return uninstallEditor(app);
    if (!(await closeWorkspaceAppTab(app)) || !setWorkspaceInstalled(app, false)) return;
    for (const owner of useLauncherThreads.getState().keys()) {
      forgetThreadTab(owner, `workspace:${shellAppKey(app)}`);
    }
    return;
  }
  const [details, dirty] = await Promise.all([
    uninstallDetails(app, gt).catch(() => undefined),
    unsavedEditor(app.id),
  ]);
  const unsaved = dirty || details?.unsaved || (isLocalApp(app) && !app.saved);
  const names = details?.names?.every((name) => name?.trim()) ? details.names : undefined;
  const confirmed = await confirmDesktopAction({
    title: gt("Uninstall {name}?", { name: app.name }),
    description: gt(
      "This removes the app, its local files and installed mods. Your chats stay in Recent. Projects and documents stay where you saved them.",
    ),
    warning: unsaved
      ? gt("You have unsaved changes in {name}. Save them before uninstalling.", { name: app.name })
      : liveTab(app.id)
        ? gt("Save any unsaved changes before uninstalling.")
        : undefined,
    summary: names
      ? gt("{count, plural, one {{count} installed mod} other {{count} installed mods}}", {
          count: names.length,
        })
      : gt("Could not check your installed mods."),
    items: names,
    confirm: gt("Uninstall"),
  });
  if (confirmed) await uninstallEditor(app);
}

export async function showAppMenu(
  event: Pick<ReactMouseEvent, "clientX" | "clientY" | "type" | "button" | "detail">,
  gt: (message: string, options?: { name: string }) => string,
  actions: {
    open: () => void;
    publish?: (() => void) | undefined;
    copyLink?: (() => void) | undefined;
    uninstall?: (() => Promise<void>) | undefined;
  },
) {
  const api = readLocalApi();
  if (!api) return;
  const choice = await api.contextMenu.show(
    [
      { id: "open", label: gt("Open") },
      ...(actions.publish ? [{ id: "publish", label: gt("Publish app") }] : []),
      ...(actions.copyLink ? [{ id: "copy", label: gt("Copy Store link") }] : []),
      ...(actions.uninstall
        ? [{ id: "uninstall", label: gt("Uninstall..."), destructive: true, separatorBefore: true }]
        : []),
    ],
    { x: event.clientX, y: event.clientY },
    contextMenuSourceOf(event),
  );
  if (choice === "open") actions.open();
  else if (choice === "publish") actions.publish?.();
  else if (choice === "copy") actions.copyLink?.();
  else if (choice === "uninstall") await actions.uninstall?.();
}
