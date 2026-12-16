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
        "This removes the app and its mods from this device, including its local files. Your own projects and documents are kept.",
      ),
    { variant: "destructive" },
  );
  if (confirmed) await removeEditor(app);
}

/** Opens the same Open / Uninstall menu from a right-click or the tile's "..." button. */
export async function showAppMenu(
  event: Pick<ReactMouseEvent, "clientX" | "clientY" | "type" | "button" | "detail">,
  app: ArtcraftApp,
  gt: (message: string, options?: { name: string }) => string,
  open: () => void,
  position?: { x: number; y: number },
) {
  const api = readLocalApi();
  if (!api) return;
  const choice = await api.contextMenu.show(
    [
      { id: "open", label: gt("Open") },
      { id: "uninstall", label: gt("Uninstall..."), destructive: true, separatorBefore: true },
    ],
    position ?? { x: event.clientX, y: event.clientY },
    contextMenuSourceOf(event),
  );
  if (choice === "open") open();
  else if (choice === "uninstall") await uninstallApp(app, gt);
}
