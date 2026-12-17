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
 * FigCraft vouches for all of them (it only sees this window), and always when `ask` is set.
 * Resolves the frames agreed to, which the main process checks again, or null to switch nothing.
 */
export async function confirmEditionSwitch(
  appId: string,
  name: string,
  enabled: boolean,
  shown: () => boolean,
  ask = false,
): Promise<{ frames?: string } | null> {
  if (appId !== "figcraft" && appId !== "photocraft") return {};
  const local = openFrames(appId);
  const scope = await switchable(appId, enabled);
  if (!scope) return null;
  const vouched =
    !ask &&
    appId === "figcraft" &&
    scope.views > 0 &&
    scope.elsewhere === 0 &&
    (await figcraftSaved());
  if (
    scope.views > 0 &&
    !vouched &&
    !(await requestConfirmDialog(warning(scope, name), { variant: "destructive" }))
  )
    return null;
  // While waiting, a view may have opened, closed or reloaded in any window, or the version may
  // have changed. Then the answer covered other frames: switch nothing.
  const again = await switchable(appId, enabled);
  if (again?.key !== scope.key || openFrames(appId) !== local) return null;
  // An edit can land during that read. Unless FigCraft still vouches for every document, ask.
  if (vouched && !(await figcraftSaved()))
    return confirmEditionSwitch(appId, name, enabled, shown, true);
  return shown() ? { frames: scope.key } : null;
}
