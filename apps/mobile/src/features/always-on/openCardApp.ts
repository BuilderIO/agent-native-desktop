import { resolveWorkspaceAppPath, type ProactiveCard } from "@t3tools/contracts";
import { isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import * as WebBrowser from "expo-web-browser";

import { findCatalogAppById } from "../workspace-apps/mobileApps";

/** The address a card's app opens at, or null when the app is not in this build's catalog or the path is unsafe. */
export function resolveCardAppUrl(card: ProactiveCard): string | null {
  if (card.app === undefined || !isSafeAlwaysOnAppPath(card.app.path)) return null;
  const app = findCatalogAppById(card.app.appId);
  if (app === undefined || !app.ready) return null;
  try {
    return resolveWorkspaceAppPath(app.baseUrl, card.app.path);
  } catch {
    return null;
  }
}

export async function openCardApp(card: ProactiveCard): Promise<void> {
  const url = resolveCardAppUrl(card);
  if (url === null) return;
  await WebBrowser.openBrowserAsync(url);
}
