import {
  resolveWorkspaceAppPath,
  type ProactiveCard,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import { companionKey, showCompanion } from "../workspace-apps/companionStore";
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

export function openCardApp(card: ProactiveCard, threadRef: ScopedThreadRef): void {
  const url = resolveCardAppUrl(card);
  const app = card.app === undefined ? undefined : findCatalogAppById(card.app.appId);
  if (url === null || app === undefined) return;
  showCompanion(companionKey(threadRef.environmentId, threadRef.threadId), { ...app, url });
}
