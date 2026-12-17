import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { figcraftSaved } from "./FigcraftTabs";
import { editionTabs, tabGeneration } from "./library";
import { source } from "./sourceClient";

type Scope = { views: number; elsewhere: number; key: string };

function openFrames(appId: string) {
  return editionTabs(appId)
    .map((tab) => `${tab.app.id}@${tabGeneration(tab.app.id)}:${tab.url}#${tab.version}`)
    .sort()
    .join("|");
}

// The frames a switch would reload in every window, or null when this switch no longer applies.
async function switchable(appId: string, enabled: boolean): Promise<Scope | null> {
  const status = await source({ action: "editorStatus", id: appId });
  if (status.canViewOriginal !== true || (status.viewingOriginal === true) === enabled) return null;
  return status.frames ?? null;
}

function warning(scope: Scope, name: string) {
  if (scope.views === 1 && scope.elsewhere === 0)
    return m(msg("Switch {name} versions? Save your work first. Unsaved changes may be lost."), {
      name,
    });
  if (scope.views === 1)
    return m(
      msg(
        "Switch {name} versions? Its open view in another window will reload. Save your work first. Unsaved changes may be lost.",
      ),
      { name },
    );
  if (scope.elsewhere === 0)
    return m(
      msg(
        "Switch {name} versions? All {count} open views in this window will reload, including copies. Save your work first. Unsaved changes may be lost.",
      ),
      { name, count: scope.views },
    );
  return m(
    msg(
      "Switch {name} versions? All {count} open views will reload, including copies and views in other windows. Save your work first. Unsaved changes may be lost.",
    ),
    { name, count: scope.views },
  );
}

/**
 * A switch reloads the editor's frames in every window, copies included. Ask unless none is open or
 * FigCraft vouches for all of them (it only sees this window). Resolves the frames agreed to,
 * which the main process checks again, or null to switch nothing.
 */
export async function confirmEditionSwitch(
  appId: string,
  name: string,
  enabled: boolean,
  shown: () => boolean,
): Promise<{ frames?: string } | null> {
  if (appId !== "figcraft" && appId !== "photocraft") return {};
  const local = openFrames(appId);
  const scope = await switchable(appId, enabled);
  if (!scope) return null;
  if (
    scope.views > 0 &&
    !(appId === "figcraft" && scope.elsewhere === 0 && (await figcraftSaved())) &&
    !(await requestConfirmDialog(warning(scope, name), { variant: "destructive" }))
  )
    return null;
  // While waiting, a view may have opened, closed or reloaded in any window, the menu may have
  // closed, or the version may have changed. Then the answer covered other frames: switch nothing.
  const again = await switchable(appId, enabled);
  return again?.key === scope.key && openFrames(appId) === local && shown()
    ? { frames: scope.key }
    : null;
}
