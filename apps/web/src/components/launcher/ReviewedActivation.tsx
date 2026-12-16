import { useEffect, useSyncExternalStore } from "react";
import { didReloadT3 } from "./library";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { source } from "./sourceClient";

const attempts = new WeakSet<ReadonlySet<string>>();

// Reopen only after all selected mods for this tab have settled. The host
// checks for a loaded view, active work and the exact saved version again.
export function ReviewedActivation({
  appId,
  pending,
}: {
  appId: string;
  pending: ReadonlySet<string>;
}) {
  const busy = useSyncExternalStore(subscribeToGets, () => hasPendingGets(appId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host owns the loaded guest and its document safety check.
  useEffect(() => {
    if (busy || appId !== "t3" || !pending.size || attempts.has(pending)) return;
    attempts.add(pending);
    void source({ action: "reopenT3" })
      .then((reply) => {
        if (!reply.reopened) return;
        didReloadT3(pending);
        window.dispatchEvent(new Event("launcher-mods-changed"));
      })
      .catch(() => {
        // Leave the pending notice and manual Reopen available.
      });
  }, [appId, busy, pending]);
  return null;
}
