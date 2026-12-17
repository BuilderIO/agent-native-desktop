import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { removeEditor, t3App } from "./library";
import type { MouseEvent as ReactMouseEvent } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";

export function canUninstall(app: ArtcraftApp, installed: boolean) {
  return installed && app.id !== t3App.id;
}

/** The one uninstall flow: confirm, close any open tab, delete local files, drop it from My Apps. */
export async function uninstallApp(
  app: ArtcraftApp,
  gt: (message: string, options?: { name: string }) => string,
) {
  const confirmed = await requestConfirmDialog(
    gt("Uninstall {name}?", { name: app.name }) +
      "\n" +
      gt(
        "This removes the app, its local files and installed mods. Your chats stay in Recent. Projects and documents stay where you saved them.",
      ),
    { variant: "destructive", confirmLabel: gt("Uninstall") },
  );
  if (confirmed) await removeEditor(app);
}

/** The My Apps right-click menu: Open and Share for every app, Hide for built-in apps, Uninstall when it can be removed. */
export async function showAppMenu(
  event: Pick<ReactMouseEvent, "clientX" | "clientY" | "type" | "button" | "detail">,
  gt: (message: string, options?: { name: string }) => string,
  actions: {
    open: () => void;
    share: () => void;
    uninstall?: (() => Promise<void>) | undefined;
    hide?: (() => void) | undefined;
  },
) {
  const api = readLocalApi();
  if (!api) return;
  const choice = await api.contextMenu.show(
    [
      { id: "open", label: gt("Open") },
      { id: "share", label: gt("Share...") },
      ...(actions.hide ? [{ id: "hide", label: gt("Hide") }] : []),
      ...(actions.uninstall
        ? [{ id: "uninstall", label: gt("Uninstall..."), destructive: true, separatorBefore: true }]
        : []),
    ],
    { x: event.clientX, y: event.clientY },
    contextMenuSourceOf(event),
  );
  if (choice === "open") actions.open();
  else if (choice === "share") actions.share();
  else if (choice === "hide") actions.hide?.();
  else if (choice === "uninstall") await actions.uninstall?.();
}
