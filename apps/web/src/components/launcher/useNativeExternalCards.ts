import { useGT, useMessages } from "gt-react";
import { isAppInstalled } from "./library";
import { hostModActions } from "./hostMods";
import type { NativeMod } from "./NativeMods";
import {
  isRetiredNativeMod,
  nativeExternalListing,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";

export function useNativeExternalCards(appId: string, state: NativeExternalAppStatus | null) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const listing = nativeExternalListing(appId);
  const appName = listing?.name ?? appId;
  const copyById = new Map(listing?.mods.map((mod) => [mod.id, mod]) ?? []);
  // A hidden app can only manage tools on a copy already known to both Desktop and the host.
  const available = listing?.storeEnabled || (state?.installed && isAppInstalled(appId));
  const untestedVersion =
    appId === "openwhispr" &&
    state?.installed &&
    state.version &&
    state.version !== listing?.version;
  const visible = (state?.mods ?? []).filter(
    (mod) => mod.enabled || (available && !isRetiredNativeMod(appId, mod.id)),
  );
  const mods: NativeMod[] = visible.map((mod) => {
    const copy = copyById.get(mod.id);
    const name = copy ? resolveMessage(copy.name) : mod.name;
    const summary = copy ? resolveMessage(copy.summary) : mod.summary;
    const toggleTabs = appId === "ghostty" && mod.id === "toggle-tabs";
    const ghosttySuggest = appId === "ghostty" && mod.id === "natural-language-terminal";
    const ghosttyFix = appId === "ghostty" && mod.id === "fix-this-error";
    const activeStatus = toggleTabs
      ? gt`Press ⌘B in Ghostty to switch between your last two tabs.`
      : ghosttySuggest
        ? gt`Press ⌘I in Ghostty to open the floating command overlay.`
        : ghosttyFix
          ? gt`Select an error and press ⇧⌘I in Ghostty to open the floating fix overlay.`
          : gt`Active in your isolated ${{ name: appName }} profile.`;
    return {
      id: mod.id,
      name,
      summary,
      installed: mod.enabled,
      requiresApp: !state?.installed ? appName : undefined,
      status: !mod.enabled || !state?.running ? undefined : activeStatus,
      unavailable: !state?.supported
        ? gt`Requires Agent-Native on an Apple silicon Mac.`
        : untestedVersion
          ? gt`Both tools are off because this version of OpenWhispr hasn’t been tested with Agent-Native.`
          : undefined,
      ...hostModActions(appId, mod.id),
    };
  });

  return mods;
}
