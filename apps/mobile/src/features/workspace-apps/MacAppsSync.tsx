import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironmentScope, useEnvironmentSessionId } from "../../state/session";
import { checkPhoneFiles, fileChecks, type FileCheck } from "./phoneAppFiles";
import { syncPhoneApps, prunePhoneApps, hasPhoneAppFiles } from "../browser/TunnelWebView";
import { useEffect, useEffectEvent } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { subscribeAppActive } from "../../lib/appState";
import {
  useMacHandoff,
  usePairedMacs,
  useOpenPhoneApp,
  useClosePhoneApp,
} from "../mac-handoff/macHandoffState";
import type { PairedMacDestination } from "../mac-handoff/pairedMacs";
import { recordMac, retainedMacs, fileApps, retainedFileIds } from "./macLibrary";
import { useLibrary } from "./useLibrary";

const refreshers = new Set<() => void>();

/** Asks every reachable Mac for its list again, when Home or Add comes on screen. */
export function requestMacApps(): void {
  for (const refresh of refreshers) refresh();
}

// A disconnected Mac is still paired. Only reconcile after the catalog has loaded.
const pairedApps = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const ids = retainedMacs(catalog, (id) => {
    const state = get(environmentCatalog.stateAtom(id));
    return AsyncResult.isSuccess(state) ? state.value.lastFailure?.failureCause : undefined;
  });
  return ids && JSON.stringify(ids);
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
  const { environmentId } = mac;
  const session = useEnvironmentSessionId(environmentId);
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const files = fileApps(mac.online, snapshot?.phoneApps);
  const editions = files && JSON.stringify(files.map(({ id, version }) => [id, version]));
  const retain = mac.online
    ? JSON.stringify(retainedFileIds(snapshot?.phoneApps, snapshot?.unreadablePhoneAppIds))
    : undefined;
  const usable = mac.canOperate && terminal && !tunnelOff && session !== null;
  const reconcile = useEffectEvent(async (checks: Map<string, FileCheck>) => {
    if (!files) return true;
    let done = true;
    if (!usable) return done;
    for (const [id, entry] of checks) {
      const { signal } = entry.controller;
      if (signal.aborted || entry.checked) continue;
      if (!entry.wanted && !(await hasPhoneAppFiles(environmentId, id))) continue;
      if (signal.aborted) continue;
      const version = entry.version;
      const result = await open({ environmentId, input: { id, version } });
      if (result._tag !== "Success") {
        done = false;
        continue;
      }
      const { launchId, closable } = result.value;
      // checkPhoneFiles reports transfer errors as false. Close late launches too.
      if (!signal.aborted && !(await checkPhoneFiles(environmentId, id, version, launchId)))
        done = false;
      if (closable) await close({ environmentId, input: { launchId } });
    }
    return done;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only a check on this connection can authorize an online open from disk.
  useEffect(() => {
    if (!editions || !retain) return;
    const checks = new Map<string, FileCheck>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 2000;
    const retry = () => {
      if (timer || fileChecks.get(environmentId) !== checks) return;
      timer = setTimeout(run, delay);
      delay = Math.min(delay * 2, 60000);
    };
    function run() {
      clearTimeout(timer);
      timer = undefined;
      void reconcile(checks).then((done) => {
        if (!done) retry();
      }, retry);
    }
    if (usable && session !== null)
      for (const [id, version] of JSON.parse(editions) as [string, string][]) {
        checks.set(id, {
          version,
          controller: new AbortController(),
          checked: false,
          wanted: false,
          retry,
        });
      }
    fileChecks.set(environmentId, checks);
    // Retry after an open page or a transfer finishes.
    let cleanup: ReturnType<typeof setTimeout> | undefined;
    const prune = () => {
      void prunePhoneApps(environmentId, JSON.parse(retain))
        .catch(() => false)
        .then((done) => {
          if (!done && fileChecks.get(environmentId) === checks) cleanup = setTimeout(prune, 10000);
        });
    };
    prune();
    run();
    const unsubscribe = subscribeAppActive(() => {
      for (const entry of checks.values()) entry.checked = false;
      run();
    });
    return () => {
      unsubscribe();
      clearTimeout(cleanup);
      clearTimeout(timer);
      for (const entry of checks.values()) entry.controller.abort();
      fileChecks.delete(environmentId);
    };
  }, [environmentId, editions, retain, usable, session]);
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
