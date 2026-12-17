import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { figcraftSaved } from "./FigcraftTabs";
import { editionTabs, tabGeneration } from "./library";

function openFrames(appId: string) {
  return editionTabs(appId)
    .map((tab) => `${tab.app.id}@${tabGeneration(tab.app.id)}:${tab.url}#${tab.version}`)
    .sort()
    .join("|");
}

/**
 * Switching editions reloads every open frame on the editor's host, hidden tabs and photo copies
 * included. FigCraft and PhotoCraft keep work in the frame, so ask first unless nothing is open or
 * FigCraft vouches for every document saved. `stillCurrent` is asked again after any wait.
 */
export async function confirmEditionSwitch(
  appId: string,
  name: string,
  stillCurrent: () => Promise<boolean>,
) {
  if (appId !== "figcraft" && appId !== "photocraft") return true;
  const frames = openFrames(appId);
  if (!frames) return true;
  if (
    !(appId === "figcraft" && (await figcraftSaved())) &&
    !(await requestConfirmDialog(
      m(msg("Switch {name} versions? Save your work first. Unsaved changes may be lost."), {
        name,
      }),
      { variant: "destructive" },
    ))
  )
    return false;
  // While waiting, a tab may have opened, closed or reloaded, or the version may have changed.
  return openFrames(appId) === frames && (await stillCurrent());
}
