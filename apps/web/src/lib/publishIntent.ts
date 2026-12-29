import type { PublishIntentEntry } from "@t3tools/contracts/telemetry";

import { trackDesktopEvent } from "./analytics";

const DEDUPE_MS = 750;
const lastClick = new Map<string, number>();

/**
 * Call from the click handler of a Publish app or Publish mod control, after its busy guard.
 * Records that a human asked to publish, never that anything was reviewed or published. Carries
 * only the entry point: no app or mod name, id, path, account or content. Delivery, opt-out and
 * identity stay with the server's `telemetry.track`.
 */
export function trackPublishIntent(kind: "app" | "mod", entry: PublishIntentEntry): void {
  const key = `${kind}:${entry}`;
  const now = Date.now();
  const previous = lastClick.get(key);
  if (previous !== undefined && now - previous < DEDUPE_MS) return;
  lastClick.set(key, now);
  trackDesktopEvent(`desktop.publish_${kind}.clicked`, { source: entry });
}

/**
 * Call only after the Store confirmed a publication: a mod that is on GitHub with its listing
 * revision, or an app whose repository the Store accepted for review. Never for a click, an
 * approval, a cancellation, a failure or a private review. It has no properties, so no name, id,
 * path, account, repository or listing text can ride along.
 */
export function trackPublishCompleted(kind: "app" | "mod"): void {
  trackDesktopEvent(`desktop.publish_${kind}.completed`);
}

export function resetPublishIntentForTest(): void {
  lastClick.clear();
}
