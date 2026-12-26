import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { editorApp } from "./editorCompanion";
import { deletePhoneAppData, keepPhoneApp } from "../browser/TunnelWebView";

// Replaced at every disconnect, session change or new Mac catalog. A late reply can
// only mark its own entry, never the next connection or an explicitly deleted app.
export interface FileCheck {
  readonly version: string;
  readonly controller: AbortController;
  checked: boolean;
  wanted: boolean;
  retry: () => void;
}

export const fileChecks = new Map<string, Map<string, FileCheck>>();

export async function deletePhoneFiles(mac: EnvironmentId, id: string, seed: string) {
  const { openAppsStore } = await import("./pinnedAppsStore");
  const key = editorApp({ id, macId: mac }).app;
  const open = openAppsStore.getEditor(key);
  openAppsStore.closeOpen(key);
  const checks = fileChecks.get(mac);
  const entry = checks?.get(id);
  if (entry) {
    entry.controller.abort();
    checks?.set(id, { ...entry, controller: new AbortController(), checked: false, wanted: false });
  }

  if (open) {
    // Let the host commit the unmount before clearing data. A page can write
    // localStorage in its pagehide handler. Native code verifies the result.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (openAppsStore.getEditor(key)) return false;
  }
  return deletePhoneAppData(mac, id, seed);
}

export async function checkPhoneFiles(
  mac: EnvironmentId,
  id: string,
  version: string,
  launchId: string,
) {
  const entry = fileChecks.get(mac)?.get(id);
  if (!entry || entry.version !== version) return false;
  entry.wanted = true;
  try {
    const saved = await keepPhoneApp(mac, id, version, launchId, entry.controller.signal);
    if (entry.controller.signal.aborted) return false;
    if (saved) entry.checked = true;
    return saved;
  } catch {
    // Keep serving the last complete copy offline.
    return false;
  } finally {
    if (!entry.checked && !entry.controller.signal.aborted) entry.retry();
  }
}
