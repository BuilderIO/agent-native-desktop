import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { subscribeAppActive } from "../../lib/appState";
import { useMacHandoff, usePairedMacs } from "../mac-handoff/macHandoffState";
import type { PairedMacDestination } from "../mac-handoff/pairedMacs";
import { recordMac } from "./macLibrary";
import { useLibrary } from "./useLibrary";

const refreshers = new Set<() => void>();

/** Asks every reachable Mac for its list again, when Home or Add comes on screen. */
export function requestMacApps(): void {
  for (const refresh of refreshers) refresh();
}

/** Keeps the phone's copy of each Mac's app list current, whichever screen is showing. */
export function MacAppsSync() {
  const { destinations } = usePairedMacs();
  return destinations
    .filter((mac) => mac.supportsHandoff)
    .map((mac) => <MacSync key={mac.environmentId} mac={mac} />);
}

function MacSync({ mac }: { readonly mac: PairedMacDestination }) {
  const { snapshot, refresh } = useMacHandoff(mac);
  const { library, loaded, update } = useLibrary();
  // Keep the original name in storage. The display suffix depends on the other pairings.
  const name = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.get(mac.environmentId)?.target.label,
  );
  const report = snapshot
    ? {
        name: name ?? mac.name,
        phoneApps: snapshot.phoneApps,
        unreadablePhoneAppIds: snapshot.unreadablePhoneAppIds,
        ...(snapshot.customizableApps ? { customizableApps: snapshot.customizableApps } : {}),
      }
    : null;
  // Names the unsaved report, so a second one arriving while the first is being saved is saved too.
  const unsaved =
    loaded && report !== null && recordMac(library, mac.environmentId, report) !== library
      ? JSON.stringify(report)
      : null;
  const persist = useEffectEvent(() => {
    if (report) void update((value) => recordMac(value, mac.environmentId, report));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persists what the Mac reports, so Home can show it while the Mac sleeps.
  useEffect(() => {
    if (unsaved) persist();
  }, [unsaved]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Desktop saves can happen while this client is suspended.
  useEffect(() => {
    if (!mac.online) return;
    refreshers.add(refresh);
    const unsubscribe = subscribeAppActive(refresh);
    return () => {
      refreshers.delete(refresh);
      unsubscribe();
    };
  }, [mac.online, refresh]);
  return null;
}
