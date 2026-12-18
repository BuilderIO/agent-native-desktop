import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { type EditionFreeze, freezeEdition } from "./editionFreeze";
import { figcraftSaved } from "./FigcraftTabs";
import { editionTabs, tabGeneration } from "./library";
import { source } from "./sourceClient";

export { FREEZE_LIMIT_MS } from "./editionFreeze";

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
 * Every window holds its views still before the question, so none takes input once it is answered.
 * Resolves the frames agreed to, "ask" when the hold or FigCraft's vouching lapsed, or null.
 */
async function agree(
  appId: string,
  name: string,
  enabled: boolean,
  ask: boolean,
  freeze: () => EditionFreeze,
): Promise<{ frames: string; consented?: true } | "ask" | null> {
  const local = openFrames(appId);
  const scope = await switchable(appId, enabled);
  if (!scope) return null;
  // Unless every other window answered that it holds its views, nothing is asked or switched.
  const hold = freeze();
  if (!(await hold.hold())) return null;
  const vouched =
    !ask &&
    appId === "figcraft" &&
    scope.views > 0 &&
    scope.elsewhere === 0 &&
    (await figcraftSaved());
  const consented = scope.views > 0 && !vouched;
  if (consented && !(await requestConfirmDialog(warning(scope, name), { variant: "destructive" })))
    return null;
  // The hold lapsed while the question was open: views may have taken input since, so ask again.
  if (!hold.live()) return "ask";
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
  // Build only on an explicit comparison, before freezing any open views.
  if (enabled) {
    await source({ action: "editorEnsureOriginal", id: appId });
    if (!shown()) return null;
  }
  if (appId !== "figcraft" && appId !== "photocraft")
    return await source({ action: "editorViewOriginal", id: appId, enabled });
  // The main process answers `unsaved` when an edit landed while the switch waited: then ask.
  for (const ask of [false, true]) {
    let freeze = undefined as EditionFreeze | undefined;
    let switched = false;
    try {
      const go = await agree(appId, name, enabled, ask, () => (freeze ??= freezeEdition(appId)));
      if (go === "ask") continue;
      // Agreeing is bound to the freeze: once it may thaw, the switch is stale and never sent.
      if (!go || !shown() || !freeze?.live()) return null;
      const { switchId, expiresAt } = freeze;
      const reply = await source({
        action: "editorViewOriginal",
        id: appId,
        enabled,
        ...go,
        switchId,
        expiresAt,
      });
      if (reply.unsaved === true) continue;
      switched = reply.expired !== true && (reply.viewingOriginal === true) === enabled;
      return reply;
    } finally {
      await freeze?.release(switched);
    }
  }
  return null;
}
