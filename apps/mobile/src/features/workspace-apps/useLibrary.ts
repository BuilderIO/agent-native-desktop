import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "react-native";

import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { libraryApps, type MacLibrary } from "./macLibrary";
import { updateEditor } from "./launcherEditors";

const emptyLibrary: MacLibrary = {};

/** The phone's apps: what each Mac last listed, plus the websites the person added. */
export function useLibrary() {
  const prefs = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const { environments } = useEnvironments();
  const value = AsyncResult.isSuccess(prefs) ? prefs.value : undefined;
  const library = value?.macLibrary ?? emptyLibrary;
  const legacy = value?.macAppChoices ?? {};
  const apps = libraryApps({
    library,
    environmentIds: environments.map((environment) => environment.environmentId),
    additions: value?.launcherApps ?? {},
    legacy,
    // Android currently shares a proxy override across all WebViews.
    macApps: Platform.OS === "ios",
  });
  const update = (change: (library: MacLibrary) => MacLibrary) =>
    save({ transform: (current) => ({ macLibrary: change(current.macLibrary ?? emptyLibrary) }) });
  const pick = (id: string, copy: string) =>
    update((current) => ({ ...current, picked: { ...current.picked, [id]: copy } }));
  /** Puts an app on Home. A Mac copy is there unless removed; a website has to be added. */
  const add = (id: string) =>
    save({
      transform: (current) => ({
        macLibrary: {
          ...current.macLibrary,
          hidden: (current.macLibrary?.hidden ?? []).filter((hidden) => hidden !== id),
        },
        launcherApps: updateEditor(
          current.launcherApps,
          id,
          current.launcherApps?.[id] ?? "standard",
        ),
      }),
    });
  const remove = (id: string) =>
    save({
      transform: (current) => ({
        macLibrary: {
          ...current.macLibrary,
          hidden: [...(current.macLibrary?.hidden ?? []).filter((hidden) => hidden !== id), id],
        },
        launcherApps: updateEditor(current.launcherApps, id, null),
      }),
    });
  return {
    apps,
    library,
    legacy,
    loaded: value !== undefined,
    update,
    pick,
    add,
    remove,
  };
}
