import type { PublishIntentEntry } from "@t3tools/contracts";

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

export function resetPublishIntentForTest(): void {
  lastClick.clear();
}
