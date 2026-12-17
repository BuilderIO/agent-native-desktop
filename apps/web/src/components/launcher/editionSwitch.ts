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

const FROZEN = "data-edition-switching";
/** Longest a switch keeps the editor's views from taking input, whatever happens to the request. */
export const FREEZE_LIMIT_MS = 30_000;
const RELOAD_LIMIT_MS = 5_000;

/**
 * Stops the editor's views in this window, hidden ones included, from taking input until
 * `release`. After a switch, `release(true)` waits for each view to load the other version.
 * Views React already made inert are left to React.
 */
function freezeEdition(appId: string) {
  const frames = [
    ...document.querySelectorAll<HTMLIFrameElement>(
      `iframe[data-launcher-app-frame][data-editor-id="${appId}"]`,
    ),
  ].filter((frame) => !frame.inert);
  const loaded = frames.map(
    (frame) =>
      new Promise<void>((resolve) =>
        frame.addEventListener("load", () => resolve(), { once: true }),
      ),
  );
  for (const frame of frames) {
    frame.inert = true;
    frame.setAttribute(FROZEN, "");
  }
  let done = false;
  const thaw = () => {
    if (done) return;
    done = true;
    clearTimeout(limit);
    for (const frame of frames) {
      frame.inert = false;
      frame.removeAttribute(FROZEN);
    }
  };
  const limit = setTimeout(thaw, FREEZE_LIMIT_MS);
  return async (switched = false) => {
    if (switched)
      await Promise.race([
        Promise.all(loaded),
        new Promise((resolve) => setTimeout(resolve, RELOAD_LIMIT_MS)),
      ]);
    thaw();
  };
}

/**
 * A switch reloads the editor's frames in every window, copies included. Ask unless none is open or
 * FigCraft vouches for all of them (it only sees this window), and always when `ask` is set.
 * Calls `hold` once the answer is in. Resolves the frames agreed to, which the main process checks
 * again, "ask" when FigCraft stopped vouching, or null to switch nothing.
 */
async function agree(
  appId: string,
  name: string,
  enabled: boolean,
  ask: boolean,
  hold: () => void,
): Promise<{ frames: string; consented?: true } | "ask" | null> {
  const local = openFrames(appId);
  const scope = await switchable(appId, enabled);
  if (!scope) return null;
  const vouched =
    !ask &&
    appId === "figcraft" &&
    scope.views > 0 &&
    scope.elsewhere === 0 &&
    (await figcraftSaved());
  const consented = scope.views > 0 && !vouched;
  if (consented && !(await requestConfirmDialog(warning(scope, name), { variant: "destructive" })))
    return null;
  hold();
  // While waiting, a view may have opened, closed or reloaded in any window, or the version may
  // have changed. Then the answer covered other frames: switch nothing.
  const again = await switchable(appId, enabled);
  if (again?.key !== scope.key || openFrames(appId) !== local) return null;
  // An edit can land during that read. Unless FigCraft still vouches for every document, ask.
  if (vouched && !(await figcraftSaved())) return "ask";
  return consented ? { frames: scope.key, consented } : { frames: scope.key };
}

/**
 * Switches `appId` between its original and kept versions, asking first when its open views may
 * lose work. From the answer until they reload, they take no input. Resolves the new status, or
 * null when nothing switched.
 */
export async function switchEdition(
  appId: string,
  name: string,
  enabled: boolean,
  shown: () => boolean,
) {
  if (appId !== "figcraft" && appId !== "photocraft")
    return await source({ action: "editorViewOriginal", id: appId, enabled });
  // The main process answers `unsaved` when an edit landed while the switch waited: then ask.
  for (const ask of [false, true]) {
    let release = undefined as ((switched?: boolean) => Promise<void>) | undefined;
    let switched = false;
    try {
      const go = await agree(appId, name, enabled, ask, () => (release ??= freezeEdition(appId)));
      if (go === "ask") continue;
      if (!go || !shown()) return null;
      const reply = await source({ action: "editorViewOriginal", id: appId, enabled, ...go });
      if (reply.unsaved === true) continue;
      switched = (reply.viewingOriginal === true) === enabled;
      return reply;
    } finally {
      await release?.(switched);
    }
  }
  return null;
}
