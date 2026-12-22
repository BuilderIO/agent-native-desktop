import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "../../connection/catalog";
import { syncPhoneApps, keepPhoneApp, phoneAppVersion } from "../browser/TunnelWebView";
import { useEffect, useEffectEvent } from "react";

import { subscribeAppActive } from "../../lib/appState";
import {
  useMacHandoff,
  usePairedMacs,
  useOpenPhoneApp,
  useClosePhoneApp,
} from "../mac-handoff/macHandoffState";
import type { PairedMacDestination } from "../mac-handoff/pairedMacs";
import { recordMac } from "./macLibrary";
import { useLibrary } from "./useLibrary";

const refreshers = new Set<() => void>();

/** Asks every reachable Mac for its list again, when Home or Add comes on screen. */
export function requestMacApps(): void {
  for (const refresh of refreshers) refresh();
}

// A disconnected Mac is still paired. Only reconcile after the catalog has loaded.
const pairedApps = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return null;
  const paired = [];
  for (const id of catalog.entries.keys()) {
    const state = get(environmentCatalog.stateAtom(id));
    if (AsyncResult.isSuccess(state) && state.value.lastFailure?.failureCause === "session_revoked")
      continue;
    paired.push(id);
  }
  return JSON.stringify(paired);
});

/** Keeps the phone's copy of each Mac's app list current, whichever screen is showing. */
export function MacAppsSync() {
  const { destinations } = usePairedMacs();
  const paired = useAtomValue(pairedApps);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remove executable files on unpair and authenticated revocation, even if no app is open.
  useEffect(() => {
    if (paired !== null) void syncPhoneApps(JSON.parse(paired))?.catch(() => {});
  }, [paired]);
  return destinations
    .filter((mac) => mac.supportsHandoff)
    .map((mac) => <MacSync key={mac.environmentId} mac={mac} />);
}

function MacSync({ mac }: { readonly mac: PairedMacDestination }) {
  const { snapshot, refresh } = useMacHandoff(mac);
  const { library, loaded, update } = useLibrary();
  const open = useOpenPhoneApp();
  const close = useClosePhoneApp();
  const files =
    mac.online && mac.canOperate
      ? snapshot?.phoneApps?.filter((app) => app.needsMac === false)
      : undefined;
  const editions = files && JSON.stringify(files.map(({ id, version }) => [id, version]));
  const reconcile = useEffectEvent(async (signal: AbortSignal) => {
    const { environmentId } = mac;
    // One lease at a time, including for an unchanged version. The phone hashes its actual bytes.
    for (const { id, version } of files ?? []) {
      if (signal.aborted) return;
      if (!(await phoneAppVersion(environmentId, id)) || signal.aborted) continue;
      const result = await open({ environmentId, input: { id, version } });
      if (result._tag !== "Success") continue;
      const { launchId, closable } = result.value;
      try {
        if (!signal.aborted) await keepPhoneApp(environmentId, id, version, launchId);
      } catch {
        // Interrupted transfers leave the last complete version available.
      } finally {
        if (closable) await close({ environmentId, input: { launchId } });
      }
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Compare previously opened apps after reconnect and after the Mac publishes a save.
  useEffect(() => {
    if (!editions) return;
    const controller = new AbortController();
    void reconcile(controller.signal);
    return () => controller.abort();
  }, [editions]);
  const report = snapshot
    ? {
        name: mac.name,
        phoneApps: snapshot.phoneApps,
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
