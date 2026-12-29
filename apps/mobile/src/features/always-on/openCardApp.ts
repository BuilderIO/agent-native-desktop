import { resolveWorkspaceAppPath } from "@t3tools/contracts/workspaceAppPath";
import { type ProactiveCard, type ProactiveCardApp } from "@t3tools/contracts/alwaysOn";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import { companionKey, showCompanion } from "../workspace-apps/companionStore";
import { findCatalogAppById } from "../workspace-apps/mobileApps";

/** The address a card's app opens at, or null when the app is not in this build's catalog or the path is unsafe. */
export function resolveCardAppUrl(card: ProactiveCard, path = card.app?.path): string | null {
  return card.app === undefined || path === undefined
    ? null
    : (resolveAppDestination({ appId: card.app.appId, path })?.url ?? null);
}

function resolveAppDestination(destination: ProactiveCardApp) {
  if (!isSafeAlwaysOnAppPath(destination.path)) return null;
  const app = findCatalogAppById(destination.appId);
  if (app === undefined || !app.ready) return null;
  try {
    return { ...app, url: resolveWorkspaceAppPath(app.baseUrl, destination.path) };
  } catch {
    return null;
  }
}

export function openCardApp(card: ProactiveCard, threadRef: ScopedThreadRef): void {
  if (card.app !== undefined) openAlwaysOnApp(card.app, threadRef);
}

export function openAlwaysOnApp(destination: ProactiveCardApp, threadRef: ScopedThreadRef): void {
  const app = resolveAppDestination(destination);
  if (app === null) return;
  showCompanion(companionKey(threadRef.environmentId, threadRef.threadId), app);
}
