import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { updateEditor, type EditorMode, type LauncherApps } from "./launcherEditors";

export function useLauncherEditors() {
  const prefs = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const apps: LauncherApps = AsyncResult.isSuccess(prefs) ? (prefs.value.launcherApps ?? {}) : {};
  const disabled = saving !== null || !AsyncResult.isSuccess(prefs) || prefs.waiting;
  const change = async (id: string, mode: EditorMode | null) => {
    if (disabled) return false;
    setSaving(id);
    setFailed(false);
    const result = await save({
      transform: (current) => ({
        launcherApps: updateEditor(current.launcherApps, id, mode),
      }),
    });
    setFailed(result._tag === "Failure");
    setSaving(null);
    return result._tag === "Success";
  };
  const choices = AsyncResult.isSuccess(prefs) ? (prefs.value.macAppChoices ?? {}) : {};
  const remember = (id: string, choice: NonNullable<(typeof choices)[string]>) =>
    save({
      transform: (current) => ({ macAppChoices: { ...current.macAppChoices, [id]: choice } }),
    });
  return {
    apps,
    choices,
    remember,
    disabled,
    saving,
    failed: failed || AsyncResult.isFailure(prefs),
    change,
  };
}
