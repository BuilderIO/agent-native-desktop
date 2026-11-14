import { companionKey, showCompanion } from "../workspace-apps/companionStore";
import { phoneApps } from "../workspace-apps/mobileApps";
import { isHostedAppUrl } from "./protocol";

export function parseNativeAppLink(path: string) {
  try {
    const url = new URL(path, "https://shell.invalid");
    const match = /^\/threads\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    const target = url.searchParams.get("nativeApp");
    if (!match || !target) return null;
    const app = phoneApps.find((entry) => isHostedAppUrl(target, entry.baseUrl));
    if (!app) return null;
    return {
      key: companionKey(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!)),
      app,
      url: target,
    };
  } catch {
    return null;
  }
}

export function restoreNativeAppLink(path: string): void {
  const target = parseNativeAppLink(path);
  if (target) showCompanion(target.key, { ...target.app, url: target.url });
}
