import type { EnvironmentId } from "@t3tools/contracts";
import { keepPhoneApp } from "../browser/TunnelWebView";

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

export function forgetPhoneFiles(mac: string, id: string) {
  const checks = fileChecks.get(mac);
  const entry = checks?.get(id);
  if (!entry) return;
  entry.controller.abort();
  checks?.set(id, { ...entry, controller: new AbortController(), checked: false, wanted: false });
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
